import { Injectable } from '@nestjs/common';
import {
  type Page,
  pageArgs,
  type PaginationQueryDto,
  toPage,
} from '../common/pagination.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { PointsAction } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toUserSummary, type UserSummary } from '../users/user-profile.js';
import {
  POINTS_FOR,
  pointsFor,
  seasonAt,
  VERIFIED_MULTIPLIER,
} from './points-rules.js';
import {
  IDENTITY_FIELDS,
  isIdentityVerified,
} from '../users/identity-level.js';

export interface PointsEntryView {
  id: string;
  action: PointsAction;
  points: number;
  createdAt: string;
}

export interface MyPoints {
  season: number;
  seasonPoints: number;
  totalPoints: number;
  isVerified: boolean;
  multiplier: number;
  /** What each action is worth now, before the multiplier. */
  rules: Record<PointsAction, number>;
}

export interface LeaderboardEntry {
  rank: number;
  user: UserSummary;
  points: number;
}

const LEADERBOARD_SIZE = 20;

/** One day as the server counts it: "2026-12-16". */
const today = () => new Date().toISOString().slice(0, 10);

/**
 * Somewhere Points: recognition for what someone brings to the community.
 * They are never presented as money nor as a promise of a token. Each
 * movement is kept, and counts once per thing that earned it.
 */
@Injectable()
export class PointsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Gives (or takes) the Points of an action, once per sourceKey. Pass the
   * transaction of what earned them, so both happen or neither does.
   */
  async award(
    userId: string,
    action: PointsAction,
    sourceKey: string,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    const user = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: IDENTITY_FIELDS,
    });
    await tx.pointsEntry.createMany({
      data: {
        userId,
        action,
        sourceKey,
        points: pointsFor(action, isIdentityVerified(user)),
        season: seasonAt(new Date()),
      },
      skipDuplicates: true,
    });
  }

  /** The Points of using Somewhere on a day: once a day. */
  recordDailyVisit(userId: string): Promise<void> {
    return this.award(userId, 'daily_visit', `daily:${today()}`);
  }

  async mine(userId: string): Promise<MyPoints> {
    const season = seasonAt(new Date());
    const [user, seasonSum, totalSum] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: IDENTITY_FIELDS,
      }),
      this.prisma.pointsEntry.aggregate({
        where: { userId, season },
        _sum: { points: true },
      }),
      this.prisma.pointsEntry.aggregate({
        where: { userId },
        _sum: { points: true },
      }),
    ]);
    const isVerified = isIdentityVerified(user);
    return {
      season,
      seasonPoints: seasonSum._sum.points ?? 0,
      totalPoints: totalSum._sum.points ?? 0,
      isVerified,
      multiplier: isVerified ? VERIFIED_MULTIPLIER : 1,
      rules: POINTS_FOR,
    };
  }

  async history(
    userId: string,
    query: PaginationQueryDto,
  ): Promise<Page<PointsEntryView>> {
    const rows = await this.prisma.pointsEntry.findMany({
      where: { userId },
      ...pageArgs(query),
    });
    return toPage(rows, query.limit, ({ id, action, points, createdAt }) => ({
      id,
      action,
      points,
      createdAt: createdAt.toISOString(),
    }));
  }

  /** Who has the most Points this season. Restricted accounts are left out. */
  async leaderboard(): Promise<{
    season: number;
    entries: LeaderboardEntry[];
  }> {
    const season = seasonAt(new Date());
    const totals = await this.prisma.pointsEntry.groupBy({
      by: ['userId'],
      where: { season, user: { identityStatus: { not: 'restricted' } } },
      _sum: { points: true },
      orderBy: { _sum: { points: 'desc' } },
      having: { points: { _sum: { gt: 0 } } },
      take: LEADERBOARD_SIZE,
    });
    const users = await this.prisma.user.findMany({
      where: { id: { in: totals.map((total) => total.userId) } },
    });
    const byId = new Map(users.map((user) => [user.id, user]));
    return {
      season,
      entries: totals.flatMap((total, index) => {
        const user = byId.get(total.userId);
        return user
          ? [
              {
                rank: index + 1,
                user: toUserSummary(user),
                points: total._sum.points ?? 0,
              },
            ]
          : [];
      }),
    };
  }
}
