import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import type { IdentityStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  IDENTITY_FIELDS,
  isHumanVerified,
  isIdentityVerified,
} from '../users/identity-level.js';
import {
  type DiditConfig,
  FETCH_SESSION_STATUS,
  type FetchSessionStatus,
  isValidWebhook,
  START_SESSION,
  type StartSession,
  toIdentityStatus,
} from './didit.js';
import { type WorldIdState, WorldIdService } from './world-id.service.js';

/** Didit is asked about one user's session at most this often. */
const CHECK_EVERY_MS = 10_000;
/** Statuses Didit can still change; the others are final. */
const OPEN_STATUSES: IdentityStatus[] = ['unverified', 'pending'];

export interface VerificationState {
  /** Didit's outcome. */
  status: IdentityStatus;
  /** Whether Didit can be started now: false until it is set up. */
  isAvailable: boolean;
  worldId: WorldIdState;
  /** A document proves who the person is (Didit). */
  identityVerified: boolean;
  /** One unique human: World ID, or a verified identity. */
  humanVerified: boolean;
}

interface DiditWebhook {
  session_id?: string;
  status?: string;
  webhook_type?: string;
}

/**
 * Identity verification, done by Didit. Somewhere keeps only the outcome:
 * documents, faces and personal data stay with the provider. It proves who
 * someone is, never that they are reliable: that is what the scores measure.
 */
@Injectable()
export class VerificationService {
  private readonly logger = new Logger(VerificationService.name);
  /** When Didit was last asked about each user's session. */
  private readonly lastChecks = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    @Inject(START_SESSION) private readonly startSession: StartSession,
    @Inject(FETCH_SESSION_STATUS)
    private readonly fetchSessionStatus: FetchSessionStatus,
    private readonly worldId: WorldIdService,
  ) {}

  /**
   * While the outcome is open, Didit is asked for it here too: its webhook
   * cannot reach a backend without a public address, such as one in
   * development. With the webhook, this only confirms what it said.
   */
  async state(userId: string, now = Date.now()): Promise<VerificationState> {
    const didit = this.config.get('DIDIT', { infer: true });
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { identityStatus: true, identitySessionId: true },
    });
    let status = user.identityStatus;
    if (
      didit &&
      user.identitySessionId &&
      OPEN_STATUSES.includes(status) &&
      now - (this.lastChecks.get(userId) ?? 0) >= CHECK_EVERY_MS
    ) {
      this.lastChecks.set(userId, now);
      status =
        (await this.askDidit(didit, userId, user.identitySessionId)) ?? status;
    }
    const [worldId, levels] = await Promise.all([
      this.worldId.state(userId),
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: IDENTITY_FIELDS,
      }),
    ]);
    return {
      status,
      isAvailable: didit !== null,
      worldId,
      identityVerified: isIdentityVerified(levels),
      humanVerified: isHumanVerified(levels),
    };
  }

  /** Keeps what Didit says about the session. Null if nothing changed. */
  private async askDidit(
    didit: DiditConfig,
    userId: string,
    sessionId: string,
  ): Promise<IdentityStatus | null> {
    let diditStatus: string | null;
    try {
      diditStatus = await this.fetchSessionStatus(didit, sessionId);
    } catch (error) {
      this.logger.warn(
        `Didit could not be asked about session ${sessionId}: ${(error as Error).message}`,
      );
      return null;
    }
    const status = diditStatus ? toIdentityStatus(diditStatus) : null;
    if (!status) return null;
    // Only for this session, and never lifting a restriction
    const { count } = await this.prisma.user.updateMany({
      where: {
        id: userId,
        identitySessionId: sessionId,
        identityStatus: { not: 'restricted' },
      },
      data: { identityStatus: status },
    });
    return count > 0 ? status : null;
  }

  /** The address of Didit's page where the user verifies themselves. */
  async start(userId: string): Promise<{ url: string }> {
    const didit = this.config.get('DIDIT', { infer: true });
    if (!didit) {
      throw new ServiceUnavailableException(
        'Identity verification is not available yet',
      );
    }
    const { status, identityVerified } = await this.state(userId);
    if (identityVerified || status === 'restricted') {
      throw new ConflictException('Your identity cannot be verified again');
    }

    const returnUrl = `${this.config.get('FRONT_URL', { infer: true })}/verification`;
    const { sessionId, url } = await this.startSession(
      didit,
      userId,
      returnUrl,
    );
    await this.prisma.user.update({
      where: { id: userId },
      data: { identitySessionId: sessionId },
    });
    return { url };
  }

  /** What Didit tells about a session, signed with the shared secret. */
  async receiveWebhook(
    body: DiditWebhook,
    signature: string | undefined,
    timestamp: string | undefined,
  ): Promise<void> {
    const didit = this.config.get('DIDIT', { infer: true });
    if (
      !didit ||
      !isValidWebhook(body, signature, timestamp, didit.webhookSecret)
    ) {
      throw new UnauthorizedException('Invalid signature');
    }
    const status = body.status ? toIdentityStatus(body.status) : null;
    if (!body.session_id || !status) return;

    // The session ties the answer to the account; a restricted account
    // stays restricted whatever the provider says
    const { count } = await this.prisma.user.updateMany({
      where: {
        identitySessionId: body.session_id,
        identityStatus: { not: 'restricted' },
      },
      data: { identityStatus: status },
    });
    if (count === 0) {
      this.logger.warn(`No account for Didit session ${body.session_id}`);
    }
  }
}
