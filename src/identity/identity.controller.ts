import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthenticatedUser } from '../auth/auth.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { LimitPerMinute, RATE_LIMITS } from '../common/rate-limits.js';
import {
  LinkChallengeDto,
  LinkWalletDto,
  UnlinkWalletDto,
} from './dto/link-wallet.dto.js';
import { WalletVisibilityDto } from './dto/wallet-visibility.dto.js';
import { IdentityService } from './identity.service.js';
import { WalletLinkService } from './wallet-link.service.js';

@Controller('users')
export class IdentityController {
  constructor(
    private readonly identity: IdentityService,
    private readonly walletLinks: WalletLinkService,
  ) {}

  /** Public: the few figures of the card beside every author. */
  @Get(':handle/trust')
  trust(@Param('handle') handle: string) {
    return this.identity.trustOf(handle);
  }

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

  /** The message a wallet signs to join the account. */
  @Post('me/wallets/challenge')
  @UseGuards(AuthGuard)
  @LimitPerMinute(RATE_LIMITS.signIn)
  linkChallenge(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Body() dto: LinkChallengeDto,
  ) {
    return this.walletLinks.challenge(
      currentUser.id,
      dto.family,
      dto.address,
      dto.chainId,
    );
  }

  @Post('me/wallets')
  @UseGuards(AuthGuard)
  @LimitPerMinute(RATE_LIMITS.signIn)
  link(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Body() dto: LinkWalletDto,
  ) {
    return this.walletLinks.link(currentUser.id, dto.nonce, dto.signature);
  }

  /** The message the main wallet signs to hand its place to another. */
  @Post('me/wallets/primary/challenge')
  @UseGuards(AuthGuard)
  @LimitPerMinute(RATE_LIMITS.signIn)
  primaryChallenge(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Body() dto: LinkChallengeDto,
  ) {
    return this.walletLinks.primaryChallenge(
      currentUser.id,
      dto.family,
      dto.address,
      dto.chainId,
    );
  }

  @Post('me/wallets/primary')
  @UseGuards(AuthGuard)
  @LimitPerMinute(RATE_LIMITS.signIn)
  @HttpCode(200)
  setPrimary(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Body() dto: LinkWalletDto,
  ) {
    return this.walletLinks.setPrimary(
      currentUser.id,
      dto.nonce,
      dto.signature,
    );
  }

  /** A body, not the path: a Solana address is case-sensitive base58. */
  @Delete('me/wallets')
  @UseGuards(AuthGuard)
  unlink(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Body() dto: UnlinkWalletDto,
  ) {
    return this.walletLinks.unlink(currentUser.id, dto.family, dto.address);
  }
}
