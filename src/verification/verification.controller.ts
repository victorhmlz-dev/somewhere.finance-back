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
import { VerificationService } from './verification.service.js';

@Controller('verification')
export class VerificationController {
  constructor(private readonly verification: VerificationService) {}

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
}
