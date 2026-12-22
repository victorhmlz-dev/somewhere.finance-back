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
  isValidWebhook,
  START_SESSION,
  type StartSession,
  toIdentityStatus,
} from './didit.js';

export interface VerificationState {
  status: IdentityStatus;
  /** Whether verification can be started now: false until Didit is set up. */
  isAvailable: boolean;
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

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    @Inject(START_SESSION) private readonly startSession: StartSession,
  ) {}

  async state(userId: string): Promise<VerificationState> {
    const { identityStatus } = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { identityStatus: true },
    });
    return {
      status: identityStatus,
      isAvailable: this.config.get('DIDIT', { infer: true }) !== null,
    };
  }

  /** The address of Didit's page where the user verifies themselves. */
  async start(userId: string): Promise<{ url: string }> {
    const didit = this.config.get('DIDIT', { infer: true });
    if (!didit) {
      throw new ServiceUnavailableException(
        'Identity verification is not available yet',
      );
    }
    const { status } = await this.state(userId);
    if (status === 'verified' || status === 'restricted') {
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
