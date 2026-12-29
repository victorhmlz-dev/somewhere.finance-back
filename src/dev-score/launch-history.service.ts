import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import type { TokenLaunch } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MARKET_SOURCE, type MarketSource } from '../radar/market-source.js';
import {
  type CreatorLaunch,
  normalizeTokenAddress,
  RADAR_CHAINS,
  type RadarChain,
  type RadarToken,
} from '../radar/radar-token.js';
import { RugReportsService } from '../rug-reports/rug-reports.service.js';
import { nextCheckAfter } from './dev-score-rules.js';
import {
  type DevScore,
  devScoreOf,
  followLaunch,
  type LaunchMarket,
} from './dev-score.js';

/** A launch seen in its first hours: from then on its peak is known. */
const OBSERVED_FROM_LAUNCH_MS = 6 * 60 * 60_000;
/** One request to the market at most this often, a network at a time. */
const FOLLOW_UP_EVERY_MS = 60_000;
/** The most the market answers about in one request. */
const BATCH = 30;
/** Scores are recalculated at most this often for the same creators. */
const SCORE_CACHE_MS = 60_000;
/** The most launches of one identity listed with its score. */
const LISTED_LAUNCHES = 50;

/** A creator wallet: its address as stored, and where it launched. */
export const normalizeCreator = (address: string) =>
  address.startsWith('0x') ? address.toLowerCase() : address;

export interface LaunchView {
  chain: string;
  address: string;
  name: string | null;
  symbol: string | null;
  launchpad: string | null;
  launchedAt: string;
  liquidityUsd: number | null;
  marketCapUsd: number | null;
  graduated: boolean;
  /** What became of it: null while it is too young to say. */
  outcome: 'rug' | 'collapsed' | 'alive' | 'dead' | null;
}

export interface CreatorHistory {
  devScore: DevScore;
  launches: LaunchView[];
  /** Launches Somewhere's moderators confirmed as rugs, from reports. */
  confirmedRugs: number;
}

/**
 * The history of every launch the Radar sees with its creator, followed for
 * a month in the background: the Dev Score is calculated from it. It starts
 * on the first day Somewhere runs and grows with every launch, on every
 * network, from public data only.
 */
@Injectable()
export class LaunchHistoryService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(LaunchHistoryService.name);
  private readonly turns = [...RADAR_CHAINS];
  private readonly scores = new Map<string, { at: number; score: DevScore }>();
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly rugReports: RugReportsService,
    @Inject(MARKET_SOURCE) private readonly market: MarketSource,
  ) {}

  onApplicationBootstrap() {
    if (!this.config.get('LAUNCH_TRACKING_ENABLED', { infer: true })) return;
    const run = async () => {
      try {
        await this.followUpNext();
      } catch (error) {
        this.logger.warn(
          `Launches not followed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (!this.stopped) this.timer = setTimeout(run, FOLLOW_UP_EVERY_MS);
    };
    this.timer = setTimeout(run, FOLLOW_UP_EVERY_MS);
  }

  onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** Keeps a token of the Radar whose creator is known, with today's numbers. */
  async recordFromRadar(token: RadarToken): Promise<void> {
    if (!token.creatorAddress) return;
    const now = new Date();
    const tokenAddress = normalizeTokenAddress(token.chain, token.address);
    const launchedAt = new Date(token.launchedAt);
    const market = {
      liquidityUsd: token.liquidityUsd,
      priceUsd: token.priceUsd,
      graduationPercent: token.graduationPercent,
    };
    const known = await this.prisma.tokenLaunch.findUnique({
      where: { chain_tokenAddress: { chain: token.chain, tokenAddress } },
    });
    const base = known ?? {
      chain: token.chain,
      tokenAddress,
      launchedAt,
      observedFromLaunch:
        now.getTime() - launchedAt.getTime() < OBSERVED_FROM_LAUNCH_MS,
      peakLiquidityUsd: null,
      peakPriceUsd: null,
      liquidityUsd: null,
      priceUsd: null,
      graduated: false,
      liquidityPulledAt: null,
      collapsedAt: null,
      survived7d: null,
      survived30d: null,
    };
    const followed = followLaunch(base, market, now);
    const data = {
      creatorAddress: normalizeCreator(token.creatorAddress),
      name: token.name || null,
      symbol: token.symbol || null,
      launchpad: token.launchpad.name,
      peakLiquidityUsd: followed.peakLiquidityUsd,
      peakPriceUsd: followed.peakPriceUsd,
      liquidityUsd: followed.liquidityUsd,
      priceUsd: followed.priceUsd,
      marketCapUsd: token.marketCapUsd,
      graduated: followed.graduated,
      liquidityPulledAt: followed.liquidityPulledAt,
      collapsedAt: followed.collapsedAt,
      survived7d: followed.survived7d,
      survived30d: followed.survived30d,
      checkedAt: now,
    };
    if (known) {
      await this.prisma.tokenLaunch.update({ where: { id: known.id }, data });
    } else {
      await this.prisma.tokenLaunch.createMany({
        data: [
          {
            ...data,
            chain: token.chain,
            tokenAddress,
            launchedAt,
            observedFromLaunch: base.observedFromLaunch,
            nextCheckAt: this.nextCheck(launchedAt, now),
          },
        ],
        skipDuplicates: true,
      });
    }
  }

  /**
   * Keeps the earlier launches a source lists for a creator. They were not
   * seen from the start: only how they ended counts, never a fall.
   */
  async recordListed(
    chain: RadarChain,
    creatorAddress: string,
    launches: CreatorLaunch[],
  ): Promise<void> {
    const now = new Date();
    const data = launches.flatMap((launch) => {
      const launchedAt = new Date(launch.launchedAt);
      if (Number.isNaN(launchedAt.getTime())) return [];
      return [
        {
          chain,
          tokenAddress: normalizeTokenAddress(chain, launch.address),
          creatorAddress: normalizeCreator(creatorAddress),
          launchedAt,
          observedFromLaunch: false,
          marketCapUsd: launch.marketCapUsd,
          nextCheckAt: now,
        },
      ];
    });
    if (data.length === 0) return;
    await this.prisma.tokenLaunch.createMany({ data, skipDuplicates: true });
  }

  /** The history and Dev Score of one or more wallets taken together. */
  async historyOf(
    creatorAddresses: string[],
    { now = new Date(), listed = LISTED_LAUNCHES } = {},
  ): Promise<CreatorHistory> {
    const launches = await this.prisma.tokenLaunch.findMany({
      where: { creatorAddress: { in: creatorAddresses.map(normalizeCreator) } },
      orderBy: { launchedAt: 'desc' },
    });
    const rugs = await this.confirmedRugs(launches);
    return {
      devScore: devScoreOf(launches, rugs, now),
      launches: launches
        .slice(0, listed)
        .map((launch) => this.toView(launch, rugs)),
      confirmedRugs: launches.filter((launch) =>
        rugs.has(`${launch.chain}:${launch.tokenAddress}`),
      ).length,
    };
  }

  /** The Dev Score of each creator, by stored address, from a short cache. */
  async scoresOf(creatorAddresses: string[]): Promise<Map<string, DevScore>> {
    const now = Date.now();
    const wanted = [...new Set(creatorAddresses.map(normalizeCreator))];
    const missing = wanted.filter(
      (address) => (this.scores.get(address)?.at ?? 0) < now - SCORE_CACHE_MS,
    );
    if (missing.length > 0) {
      const launches = await this.prisma.tokenLaunch.findMany({
        where: { creatorAddress: { in: missing } },
      });
      const rugs = await this.confirmedRugs(launches);
      for (const address of missing) {
        const own = launches.filter((l) => l.creatorAddress === address);
        this.scores.set(address, {
          at: now,
          score: devScoreOf(own, rugs, new Date(now)),
        });
      }
    }
    return new Map(
      wanted.map((address) => [address, this.scores.get(address)!.score]),
    );
  }

  /** The creator of a token, if a launch of it was kept. */
  async creatorOf(chain: string, address: string): Promise<TokenLaunch | null> {
    return this.prisma.tokenLaunch.findUnique({
      where: {
        chain_tokenAddress: {
          chain,
          tokenAddress: normalizeTokenAddress(chain, address),
        },
      },
    });
  }

  /** One look at the market for the launches of the next network due. */
  async followUpNext(now = new Date()): Promise<number> {
    for (let tried = 0; tried < this.turns.length; tried++) {
      const chain = this.turns.shift() as RadarChain;
      this.turns.push(chain);
      const due = await this.prisma.tokenLaunch.findMany({
        where: { chain, nextCheckAt: { lte: now } },
        orderBy: { nextCheckAt: 'asc' },
        take: BATCH,
      });
      if (due.length === 0) continue;
      await this.followUp(chain, due, now);
      return due.length;
    }
    return 0;
  }

  private async followUp(
    chain: RadarChain,
    due: TokenLaunch[],
    now: Date,
  ): Promise<void> {
    const updates = await this.market.refresh(
      chain,
      due.map((launch) => launch.tokenAddress),
    );
    const byAddress = new Map(
      [...updates].map(([address, update]) => [
        normalizeTokenAddress(chain, address),
        update,
      ]),
    );
    for (const launch of due) {
      const update = byAddress.get(launch.tokenAddress);
      // Not known to the market (yet): only looked at again later
      const market: LaunchMarket = {
        liquidityUsd: update?.liquidityUsd ?? null,
        priceUsd: update?.priceUsd ?? null,
        graduationPercent: update?.graduationPercent ?? null,
      };
      const followed = update ? followLaunch(launch, market, now) : launch;
      await this.prisma.tokenLaunch.update({
        where: { id: launch.id },
        data: {
          name: launch.name ?? update?.name ?? null,
          symbol: launch.symbol ?? update?.symbol ?? null,
          peakLiquidityUsd: followed.peakLiquidityUsd,
          peakPriceUsd: followed.peakPriceUsd,
          liquidityUsd: followed.liquidityUsd,
          priceUsd: followed.priceUsd,
          marketCapUsd: update?.marketCapUsd ?? launch.marketCapUsd,
          graduated: followed.graduated,
          liquidityPulledAt: followed.liquidityPulledAt,
          collapsedAt: followed.collapsedAt,
          survived7d: followed.survived7d,
          survived30d: followed.survived30d,
          checkedAt: update ? now : launch.checkedAt,
          nextCheckAt: this.nextCheck(launch.launchedAt, now),
        },
      });
    }
  }

  private nextCheck(launchedAt: Date, now: Date): Date | null {
    const wait = nextCheckAfter(now.getTime() - launchedAt.getTime());
    return wait === null ? null : new Date(now.getTime() + wait);
  }

  private confirmedRugs(launches: TokenLaunch[]): Promise<Set<string>> {
    return this.rugReports.confirmedAmong(
      launches.map((launch) => ({
        chain: launch.chain as RadarChain,
        address: launch.tokenAddress,
      })),
    );
  }

  private toView(launch: TokenLaunch, rugs: Set<string>): LaunchView {
    const isRug =
      launch.liquidityPulledAt !== null ||
      rugs.has(`${launch.chain}:${launch.tokenAddress}`);
    const survived = launch.survived30d ?? launch.survived7d;
    const outcome = isRug
      ? 'rug'
      : launch.collapsedAt
        ? 'collapsed'
        : survived === null
          ? null
          : survived
            ? 'alive'
            : 'dead';
    return {
      chain: launch.chain,
      address: launch.tokenAddress,
      name: launch.name,
      symbol: launch.symbol,
      launchpad: launch.launchpad,
      launchedAt: launch.launchedAt.toISOString(),
      liquidityUsd: launch.liquidityUsd,
      marketCapUsd: launch.marketCapUsd,
      graduated: launch.graduated,
      outcome,
    };
  }
}
