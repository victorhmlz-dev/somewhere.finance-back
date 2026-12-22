import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthenticatedUser } from '../auth/auth.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { WalletVisibilityDto } from './dto/wallet-visibility.dto.js';
import { IdentityService } from './identity.service.js';

@Controller('users')
export class IdentityController {
  constructor(private readonly identity: IdentityService) {}

  /** Public: anyone can see who someone is on chain. */
  @Get(':handle/identity')
  of(@Param('handle') handle: string) {
    return this.identity.of(handle);
  }

  @Patch('me/wallets')
  @UseGuards(AuthGuard)
  @HttpCode(204)
  setVisibility(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Body() dto: WalletVisibilityDto,
  ) {
    return this.identity.setWalletVisibility(
      currentUser.id,
      dto.address,
      dto.isPublic,
    );
  }
}
