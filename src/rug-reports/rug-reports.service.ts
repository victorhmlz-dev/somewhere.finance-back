import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { normalizeAddress } from '../auth/wallet-signature.js';
import type { RugReport } from '../generated/prisma/client.js';
import { PointsService } from '../points/points.service.js';
import { isUniqueViolation } from '../prisma/prisma-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { RadarChain } from '../radar/radar-token.js';
import type {
  CreateRugReportDto,
  RugDecisionDto,
  TokenDto,
} from './dto/rug-report.dto.js';
import {
  IDENTITY_FIELDS,
  isIdentityVerified,
} from '../users/identity-level.js';

export interface RugReportView {
  id: string;
  chain: string;
  tokenAddress: string;
  reason: RugReport['reason'];
  details: string;
  status: RugReport['status'];
  createdAt: string;
  reviewedAt: string | null;
}

/** A reported token waiting for a decision, with every report of it. */
export interface PendingToken {
  chain: string;
  tokenAddress: string;
  reports: (RugReportView & {
    reporter: { handle: string; isVerified: boolean };
  })[];
}

const toView = (report: RugReport): RugReportView => ({
  id: report.id,
  chain: report.chain,
  tokenAddress: report.tokenAddress,
  reason: report.reason,
  details: report.details,
  status: report.status,
  createdAt: report.createdAt.toISOString(),
  reviewedAt: report.reviewedAt?.toISOString() ?? null,
});

/** What each decision means for the Points of the reporters. */
const POINTS_OF_DECISION = {
  confirmed: 'rug_report_confirmed',
  false_report: 'false_rug_report',
  dismissed: null,
} as const;

/**
 * Rug reports by the community. Anyone signed in can report a token; a
 * moderator decides once per token. A confirmed report earns Points only to
 * reporters with a verified identity, so nobody can farm them with many
 * accounts; a false one takes Points away from anyone.
 */
@Injectable()
export class RugReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly points: PointsService,
  ) {}

  async create(
    reporterId: string,
    dto: CreateRugReportDto,
  ): Promise<RugReportView> {
    const tokenAddress = this.normalizeToken(dto);
    const decided = await this.prisma.rugReport.findFirst({
      where: { chain: dto.chain, tokenAddress, status: { not: 'pending' } },
    });
    if (decided) {
      throw new ConflictException('This token has already been reviewed');
    }
    try {
      const report = await this.prisma.rugReport.create({
        data: {
          reporterId,
          chain: dto.chain,
          tokenAddress,
          reason: dto.reason,
          details: dto.details,
        },
      });
      return toView(report);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      throw new ConflictException('You already reported this token');
    }
  }

  async mine(reporterId: string): Promise<RugReportView[]> {
    const reports = await this.prisma.rugReport.findMany({
      where: { reporterId },
      orderBy: { id: 'desc' },
      take: 50,
    });
    return reports.map(toView);
  }

  /** Of these tokens ("<chain>:<address>"), the ones confirmed as rugs. */
  async confirmedAmong(
    tokens: { chain: RadarChain; address: string }[],
  ): Promise<Set<string>> {
    const wanted = tokens.flatMap(({ chain, address }) => {
      const family = chain === 'solana' ? 'solana' : 'evm';
      const tokenAddress = normalizeAddress(family, address);
      return tokenAddress ? [{ chain, tokenAddress }] : [];
    });
    if (wanted.length === 0) return new Set();
    const confirmed = await this.prisma.rugReport.findMany({
      where: { status: 'confirmed', OR: wanted },
      select: { chain: true, tokenAddress: true },
      distinct: ['chain', 'tokenAddress'],
    });
    return new Set(confirmed.map((r) => `${r.chain}:${r.tokenAddress}`));
  }

  /** For moderators: the reported tokens still waiting, oldest first. */
  async pending(moderatorId: string): Promise<PendingToken[]> {
    await this.assertModerator(moderatorId);
    const reports = await this.prisma.rugReport.findMany({
      where: { status: 'pending' },
      include: { reporter: true },
      orderBy: { id: 'asc' },
      take: 200,
    });
    const tokens = new Map<string, PendingToken>();
    for (const { reporter, ...report } of reports) {
      const key = `${report.chain}:${report.tokenAddress}`;
      const token = tokens.get(key) ?? {
        chain: report.chain,
        tokenAddress: report.tokenAddress,
        reports: [],
      };
      token.reports.push({
        ...toView(report),
        reporter: {
          handle: reporter.handle,
          isVerified: isIdentityVerified(reporter),
        },
      });
      tokens.set(key, token);
    }
    return [...tokens.values()];
  }

  /** Decides every pending report of a token, with their Points. */
  async decide(moderatorId: string, dto: RugDecisionDto): Promise<void> {
    await this.assertModerator(moderatorId);
    const tokenAddress = this.normalizeToken(dto);
    await this.prisma.$transaction(async (tx) => {
      const reports = await tx.rugReport.findMany({
        where: { chain: dto.chain, tokenAddress, status: 'pending' },
        include: { reporter: { select: IDENTITY_FIELDS } },
      });
      if (reports.length === 0) {
        throw new NotFoundException('No pending reports of this token');
      }
      await tx.rugReport.updateMany({
        where: { id: { in: reports.map((report) => report.id) } },
        data: {
          status: dto.decision,
          reviewerId: moderatorId,
          reviewedAt: new Date(),
        },
      });

      const action = POINTS_OF_DECISION[dto.decision];
      if (!action) return;
      for (const report of reports) {
        // Points for a rug only with a verified identity; losses for anyone
        const isVerified = isIdentityVerified(report.reporter);
        if (action === 'rug_report_confirmed' && !isVerified) continue;
        await this.points.award(
          report.reporterId,
          action,
          `rug:${report.id}`,
          tx,
        );
      }
    });
  }

  private normalizeToken({ chain, tokenAddress }: TokenDto): string {
    const normalized = normalizeAddress(
      chain === 'solana' ? 'solana' : 'evm',
      tokenAddress,
    );
    if (!normalized) {
      throw new BadRequestException('That is not a token address');
    }
    return normalized;
  }

  private async assertModerator(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    // Admins hold every privilege, moderation included.
    if (user?.role !== 'moderator' && user?.role !== 'admin') {
      throw new ForbiddenException('Only moderators can do this');
    }
  }
}
