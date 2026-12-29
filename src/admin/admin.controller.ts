import { Body, Controller, Param, Put, UseGuards } from '@nestjs/common';
import { AuthGuard, type AuthenticatedUser } from '../auth/auth.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { AdminService } from './admin.service.js';
import { BadgeDto } from './dto/badge.dto.js';

@Controller('admin')
@UseGuards(AuthGuard)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  /** Grants or removes the Somewhere badge of an account. */
  @Put('users/:handle/badge')
  setBadge(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Param('handle') handle: string,
    @Body() dto: BadgeDto,
  ) {
    return this.admin.setBadge(
      currentUser.id,
      handle,
      dto.verified,
      dto.reason,
    );
  }
}
