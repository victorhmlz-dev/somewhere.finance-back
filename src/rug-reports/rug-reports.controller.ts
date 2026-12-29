import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthenticatedUser } from '../auth/auth.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { LimitPerMinute } from '../common/rate-limits.js';
import { CreateRugReportDto, RugDecisionDto } from './dto/rug-report.dto.js';
import { RugReportsService } from './rug-reports.service.js';

/** Reports per minute and IP: enough for anyone honest. */
const REPORTS_PER_MINUTE = 10;

@Controller('rug-reports')
@UseGuards(AuthGuard)
export class RugReportsController {
  constructor(private readonly reports: RugReportsService) {}

  @Post()
  @LimitPerMinute(REPORTS_PER_MINUTE)
  create(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Body() dto: CreateRugReportDto,
  ) {
    return this.reports.create(currentUser.id, dto);
  }

  /** The reports of the session's user, newest first. */
  @Get('mine')
  mine(@CurrentUser() currentUser: AuthenticatedUser) {
    return this.reports.mine(currentUser.id);
  }

  /** Moderators only. */
  @Get('pending')
  pending(@CurrentUser() currentUser: AuthenticatedUser) {
    return this.reports.pending(currentUser.id);
  }

  /** Moderators only: decides every pending report of a token. */
  @Post('decisions')
  @HttpCode(204)
  decide(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Body() dto: RugDecisionDto,
  ) {
    return this.reports.decide(currentUser.id, dto);
  }
}
