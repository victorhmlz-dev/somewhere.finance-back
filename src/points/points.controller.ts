import {
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthenticatedUser } from '../auth/auth.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { PaginationQueryDto } from '../common/pagination.js';
import { PointsService } from './points.service.js';

@Controller('points')
export class PointsController {
  constructor(private readonly points: PointsService) {}

  /** Public: the top of the season. */
  @Get('leaderboard')
  leaderboard() {
    return this.points.leaderboard();
  }

  @Get('me')
  @UseGuards(AuthGuard)
  mine(@CurrentUser() currentUser: AuthenticatedUser) {
    return this.points.mine(currentUser.id);
  }

  @Get('me/history')
  @UseGuards(AuthGuard)
  history(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Query() query: PaginationQueryDto,
  ) {
    return this.points.history(currentUser.id, query);
  }

  /** The front tells it when the Radar or the Alerts are opened. */
  @Post('daily-visit')
  @HttpCode(204)
  @UseGuards(AuthGuard)
  dailyVisit(@CurrentUser() currentUser: AuthenticatedUser) {
    return this.points.recordDailyVisit(currentUser.id);
  }
}
