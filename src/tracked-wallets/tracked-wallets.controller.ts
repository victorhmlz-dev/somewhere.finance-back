import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthenticatedUser } from '../auth/auth.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { TrackWalletDto } from './dto/tracked-wallet.dto.js';
import { TrackedWalletsService } from './tracked-wallets.service.js';

/** The wallets the session's user looks at. Nobody else sees them. */
@Controller('tracked-wallets')
@UseGuards(AuthGuard)
export class TrackedWalletsController {
  constructor(private readonly wallets: TrackedWalletsService) {}

  /** Every wallet and what it holds on the main networks, added up. */
  @Get()
  portfolio(@CurrentUser() currentUser: AuthenticatedUser) {
    return this.wallets.portfolio(currentUser.id);
  }

  @Post()
  add(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Body() body: TrackWalletDto,
  ) {
    return this.wallets.add(currentUser.id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.wallets.remove(currentUser.id, id);
  }
}
