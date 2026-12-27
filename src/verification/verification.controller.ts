import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { AuthGuard, type AuthenticatedUser } from '../auth/auth.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { LimitPerMinute, RATE_LIMITS } from '../common/rate-limits.js';
import { WorldIdProofDto } from './dto/world-id-proof.dto.js';
import { VerificationService } from './verification.service.js';
import { WorldIdService } from './world-id.service.js';

@Controller('verification')
export class VerificationController {
  constructor(
    private readonly verification: VerificationService,
    private readonly worldId: WorldIdService,
  ) {}

  @Get('me')
  @UseGuards(AuthGuard)
  state(@CurrentUser() currentUser: AuthenticatedUser) {
    return this.verification.state(currentUser.id);
  }

  @Post('start')
  @UseGuards(AuthGuard)
  start(@CurrentUser() currentUser: AuthenticatedUser) {
    return this.verification.start(currentUser.id);
  }

  /**
   * Called by Didit, never by users: set it as the webhook in the Didit
   * console. Its body is not a DTO: anything not signed is rejected first.
   */
  @Post('didit/webhook')
  @HttpCode(200)
  @SkipThrottle()
  async webhook(
    @Body() body: Record<string, unknown>,
    @Headers('x-signature-v2') signature?: string,
    @Headers('x-timestamp') timestamp?: string,
  ) {
    await this.verification.receiveWebhook(body, signature, timestamp);
    return { received: true };
  }

  /** A signed World ID request for this account. */
  @Post('world-id/request')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @LimitPerMinute(RATE_LIMITS.signIn)
  worldIdRequest(@CurrentUser() currentUser: AuthenticatedUser) {
    return this.worldId.request(currentUser.id);
  }

  /** Checks the proof World App gave, and keeps the human's nullifier. */
  @Post('world-id')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @LimitPerMinute(RATE_LIMITS.signIn)
  async verifyWorldId(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Body() dto: WorldIdProofDto,
  ) {
    await this.worldId.verify(currentUser.id, dto.idkitResponse);
    return this.verification.state(currentUser.id);
  }
}
