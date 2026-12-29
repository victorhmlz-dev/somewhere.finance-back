import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { isUniqueViolation } from '../prisma/prisma-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  isForAccount,
  VERIFY_WORLD_ID_PROOF,
  type VerifyWorldIdProof,
  type WorldIdRequest,
  worldIdRequest,
} from './world-id.js';

export interface WorldIdState {
  verified: boolean;
  isAvailable: boolean;
}

/**
 * The "human verified" badge with World ID. Its nullifier is unique per
 * human: one World ID, one account.
 */
@Injectable()
export class WorldIdService {
  private readonly logger = new Logger(WorldIdService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    @Inject(VERIFY_WORLD_ID_PROOF)
    private readonly verifyProof: VerifyWorldIdProof,
  ) {}

  private configOrFail() {
    const worldId = this.config.get('WORLD_ID', { infer: true });
    if (!worldId) {
      throw new ServiceUnavailableException('World ID is not available yet');
    }
    return worldId;
  }

  async state(userId: string): Promise<WorldIdState> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { worldIdNullifier: true },
    });
    return {
      verified: user.worldIdNullifier !== null,
      isAvailable: this.config.get('WORLD_ID', { infer: true }) !== null,
    };
  }

  /** A signed request for World App, bound to this account. */
  async request(userId: string): Promise<WorldIdRequest> {
    const worldId = this.configOrFail();
    await this.assertCanVerify(userId);
    return worldIdRequest(worldId, userId);
  }

  async verify(userId: string, result: Record<string, unknown>) {
    const worldId = this.configOrFail();
    await this.assertCanVerify(userId);
    // A proof made for another account, or another action, is not this one's
    if (!isForAccount(worldId, result, userId)) {
      throw new BadRequestException('This proof is not for your account');
    }
    let nullifier: string | null;
    try {
      nullifier = await this.verifyProof(worldId, result);
    } catch (error) {
      this.logger.warn(`World ID not reached: ${(error as Error).message}`);
      throw new ServiceUnavailableException(
        'World ID could not be reached. Try again later.',
      );
    }
    if (!nullifier) {
      throw new BadRequestException('World ID did not accept the proof');
    }
    try {
      await this.prisma.user.update({
        where: { id: userId },
        data: { worldIdNullifier: nullifier, humanVerifiedAt: new Date() },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(
          'This World ID already verifies another account',
        );
      }
      throw error;
    }
  }

  private async assertCanVerify(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { identityStatus: true, worldIdNullifier: true },
    });
    if (user.identityStatus === 'restricted' || user.worldIdNullifier) {
      throw new ConflictException('Your account cannot be verified again');
    }
  }
}
