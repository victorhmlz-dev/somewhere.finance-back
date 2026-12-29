import { Inject, Injectable, Logger } from '@nestjs/common';
import { MARKET_SOURCE, type MarketSource } from './market-source.js';
import {
  type CreatorLaunch,
  RADAR_CHAINS,
  type RadarChain,
  type RadarToken,
  radarTokenId,
  UNCHECKED_SAFETY,
} from './radar-token.js';
import type { DevScore } from '../dev-score/dev-score.js';
import {
  LaunchHistoryService,
  type LaunchView,
  normalizeCreator,
} from '../dev-score/launch-history.service.js';
import {
  type ProjectOwner,
  ProjectsService,
} from '../projects/projects.service.js';
import { RugReportsService } from '../rug-reports/rug-reports.service.js';
import { SAFETY_SOURCE, type SafetySource } from './safety-source.js';

/**
 * The public market source allows very few requests a minute, so the
 * networks take turns: one is read (two requests) at most this often.
 */
const TURN_MS = 20_000;
/** With nobody looking for this long, the next visitor waits for new data. */
const TOO_OLD_MS = 5 * 60_000;
/** Kept per network: the newest and, of the rest, the most traded. */
const NEWEST_KEPT = 15;
const MOST_TRADED_KEPT = 15;
/** Safety checks per network each time, newest tokens first. */
const CHECKS_PER_TURN = 6;
/** A young token changes quickly: checked again after this. */
const RECHECK_MS = 10 * 60_000;
/** How soon a check that failed is tried again. */
const RETRY_MS = 60_000;

/** A token as listed: with its creator's Dev Score and who claimed it. */
export interface RadarListItem extends RadarToken {
  creatorScore: Pick<DevScore, 'score' | 'level'> | null;
  project: ProjectOwner | null;
}

export interface RadarAnswer {
  items: RadarListItem[];
  /** Networks that did not answer the last time they were read. */
  unavailable: RadarChain[];
  updatedAt: string | null;
}

/** A launch of a creator. One only the safety source knows has no name. */
export interface RadarCreatorLaunch extends CreatorLaunch {
  chain: RadarChain;
  name: string | null;
  symbol: string | null;
  launchpad: string | null;
  graduationPercent: number | null;
}

export interface RadarCreator {
  address: string;
  /** Whether it is reported for earlier scams. Null if not checked. */
  isReported: boolean | null;
  /** What the Radar has in memory now. */
  launches: RadarCreatorLaunch[];
  /** From every launch kept of it, followed over time. */
  devScore: DevScore;
  /** The launches kept, newest first, with what became of them. */
  history: LaunchView[];
}

const byNewest = (a: { launchedAt: string }, b: { launchedAt: string }) =>
  Date.parse(b.launchedAt) - Date.parse(a.launchedAt);

/**
 * The tokens just launched on every network, with what public sources can
 * say about their safety. One copy for everyone, in memory: looking at it
 * makes the next network be read when its turn comes, never once per visitor.
 */
@Injectable()
export class RadarService {
  private readonly logger = new Logger(RadarService.name);
  private readonly tokens = new Map<string, RadarToken>();
  private readonly creatorLaunches = new Map<string, CreatorLaunch[]>();
  /** When each token can be checked again. */
  private readonly nextChecks = new Map<string, number>();
  private readonly unavailable = new Set<RadarChain>();
  /** The networks in the order of their turns. */
  private readonly turns = [...RADAR_CHAINS];
  private updatedAt = 0;
  private reading: Promise<void> | null = null;
  private readonly checking = new Map<RadarChain, Promise<void>>();

  constructor(
    @Inject(MARKET_SOURCE) private readonly market: MarketSource,
    @Inject(SAFETY_SOURCE) private readonly checkSafety: SafetySource,
    private readonly rugReports: RugReportsService,
    private readonly history: LaunchHistoryService,
    private readonly projects: ProjectsService,
  ) {}

  async list(): Promise<RadarAnswer> {
    const age = Date.now() - this.updatedAt;
    if (age > TOO_OLD_MS) await this.read(() => this.readNewOfAll());
    else if (age > TURN_MS) void this.read(() => this.readNextTurn());
    const tokens = [...this.tokens.values()].sort(byNewest);
    const creators = tokens.flatMap((token) =>
      token.creatorAddress ? [token.creatorAddress] : [],
    );
    const [rugs, scores, owners] = await Promise.all([
      this.rugReports.confirmedAmong(tokens),
      this.history.scoresOf(creators),
      this.projects.ownersAmong(tokens),
    ]);
    return {
      // The community's decision is Somewhere's own: never cached
      items: tokens.map((token) => {
        const score = token.creatorAddress
          ? scores.get(normalizeCreator(token.creatorAddress))
          : undefined;
        return {
          ...token,
          safety: {
            ...token.safety,
            isConfirmedRug: rugs.has(token.id),
          },
          creatorScore: score
            ? { score: score.score, level: score.level }
            : null,
          project: owners.get(token.id) ?? null,
        };
      }),
      unavailable: [...this.unavailable],
      updatedAt: this.updatedAt ? new Date(this.updatedAt).toISOString() : null,
    };
  }

  /** What is known of a creator, or null if it launched nothing seen here. */
  async creator(address: string): Promise<RadarCreator | null> {
    const memory = this.creatorInMemory(address);
    const { devScore, launches } = await this.history.historyOf([address]);
    if (!memory && launches.length === 0) return null;
    return {
      address: memory?.address ?? address,
      isReported: memory?.isReported ?? null,
      launches: memory?.launches ?? [],
      devScore,
      history: launches,
    };
  }

  private creatorInMemory(
    address: string,
  ): Pick<RadarCreator, 'address' | 'isReported' | 'launches'> | null {
    const normalize = (value: string) =>
      value.startsWith('0x') ? value.toLowerCase() : value;
    const seen = [...this.tokens.values()].filter(
      ({ creatorAddress }) =>
        creatorAddress !== null &&
        normalize(creatorAddress) === normalize(address),
    );
    const [latest] = seen;
    if (!latest?.creatorAddress) return null;

    const seenAddresses = new Set(seen.map((token) => token.address));
    const onlyListed = (
      this.creatorLaunches.get(latest.creatorAddress) ?? []
    ).filter((launch) => !seenAddresses.has(launch.address));
    const reports = seen.map((token) => token.safety.isCreatorReported);

    return {
      address: latest.creatorAddress,
      isReported: reports.includes(true)
        ? true
        : reports.includes(false)
          ? false
          : null,
      launches: [
        ...seen.map((token) => ({
          address: token.address,
          launchedAt: token.launchedAt,
          marketCapUsd: token.marketCapUsd,
          chain: token.chain,
          name: token.name,
          symbol: token.symbol,
          launchpad: token.launchpad.name,
          graduationPercent: token.graduationPercent,
        })),
        ...onlyListed.map((launch) => ({
          ...launch,
          chain: latest.chain,
          name: null,
          symbol: null,
          launchpad: null,
          graduationPercent: null,
        })),
      ].sort(byNewest),
    };
  }

  /** Waits for the reading under way. For the tests. */
  async whenRead(): Promise<void> {
    await this.reading;
  }

  /** Waits for the checks under way. For the tests. */
  async whenChecked(): Promise<void> {
    await Promise.all(this.checking.values());
  }

  /** Reads once for everyone who asks meanwhile, then checks what is new. */
  private read(work: () => Promise<void>): Promise<void> {
    this.reading ??= work().finally(() => {
      this.updatedAt = Date.now();
      this.reading = null;
      // Not waited for: the tokens are shown unchecked meanwhile
      this.checkPending();
    });
    return this.reading;
  }

  /** Only the new tokens of every network: one request each. */
  private async readNewOfAll(): Promise<void> {
    for (const chain of RADAR_CHAINS) await this.addNewTokens(chain);
  }

  private async readNextTurn(): Promise<void> {
    const chain = this.turns.shift() as RadarChain;
    this.turns.push(chain);
    await this.addNewTokens(chain);
    await this.updatePrices(chain);
  }

  private async addNewTokens(chain: RadarChain): Promise<void> {
    try {
      for (const found of await this.market.newTokens(chain)) {
        const id = radarTokenId(chain, found.address);
        // A second pool of the same token is not another launch
        if (this.tokens.has(id)) continue;
        this.tokens.set(id, {
          ...found,
          id,
          holders: null,
          creatorAddress: null,
          safety: UNCHECKED_SAFETY,
          checkedAt: null,
        });
      }
      this.unavailable.delete(chain);
    } catch (error) {
      // One network that does not answer does not hide the others
      this.unavailable.add(chain);
      this.warn(`Market of ${chain} not read`, error);
    }
    this.forgetOldTokens(chain);
  }

  private async updatePrices(chain: RadarChain): Promise<void> {
    try {
      const updates = await this.market.refresh(
        chain,
        this.tokensOf(chain).map((token) => token.address),
      );
      for (const token of this.tokensOf(chain)) {
        const update = updates.get(token.address);
        if (update) this.tokens.set(token.id, { ...token, ...update });
      }
    } catch (error) {
      this.warn(`Prices of ${chain} not refreshed`, error);
    }
  }

  /** The tokens of a network, newest first. */
  private tokensOf(chain: RadarChain): RadarToken[] {
    return [...this.tokens.values()]
      .filter((token) => token.chain === chain)
      .sort(byNewest);
  }

  /** Drops what is neither new nor traded, with all that was known of it. */
  private forgetOldTokens(chain: RadarChain): void {
    const forgotten = this.tokensOf(chain)
      .slice(NEWEST_KEPT)
      .sort((a, b) => (b.volume24hUsd ?? 0) - (a.volume24hUsd ?? 0))
      .slice(MOST_TRADED_KEPT);
    for (const { id } of forgotten) {
      this.tokens.delete(id);
      this.nextChecks.delete(id);
    }
    const creators = new Set(
      [...this.tokens.values()].map((token) => token.creatorAddress),
    );
    for (const address of this.creatorLaunches.keys()) {
      if (!creators.has(address)) this.creatorLaunches.delete(address);
    }
  }

  /** The tokens of a network, one by one; the networks at the same time. */
  private checkPending(): void {
    for (const chain of RADAR_CHAINS) {
      if (this.checking.has(chain)) continue;
      const work = this.checkChain(chain).finally(() =>
        this.checking.delete(chain),
      );
      this.checking.set(chain, work);
    }
  }

  private async checkChain(chain: RadarChain): Promise<void> {
    const now = Date.now();
    const nextCheck = ({ id }: RadarToken) => this.nextChecks.get(id) ?? 0;
    const pending = this.tokensOf(chain)
      .filter((token) => nextCheck(token) <= now)
      // Those never checked go first
      .sort((a, b) => nextCheck(a) - nextCheck(b))
      .slice(0, CHECKS_PER_TURN);
    for (const token of pending) await this.check(token);
  }

  private async check({ id, chain, address }: RadarToken): Promise<void> {
    this.nextChecks.set(id, Date.now() + RECHECK_MS);
    try {
      const report = await this.checkSafety(chain, address);
      const token = this.tokens.get(id);
      if (!report || !token) return;
      const checked: RadarToken = {
        ...token,
        safety: report.safety,
        holders: report.holders ?? token.holders,
        creatorAddress: report.creatorAddress ?? token.creatorAddress,
        checkedAt: new Date().toISOString(),
      };
      this.tokens.set(id, checked);
      if (report.creatorAddress && report.creatorLaunches.length > 0) {
        this.creatorLaunches.set(report.creatorAddress, report.creatorLaunches);
      }
      await this.keepInHistory(checked, report.creatorLaunches);
    } catch (error) {
      this.nextChecks.set(id, Date.now() + RETRY_MS);
      this.warn(`Safety of ${id} not checked`, error);
    }
  }

  /** Kept for the Dev Score; the Radar goes on if the database fails. */
  private async keepInHistory(
    token: RadarToken,
    listed: CreatorLaunch[],
  ): Promise<void> {
    if (!token.creatorAddress) return;
    try {
      await this.history.recordFromRadar(token);
      const earlier = listed.filter(
        (launch) => launch.address !== token.address,
      );
      await this.history.recordListed(
        token.chain,
        token.creatorAddress,
        earlier,
      );
    } catch (error) {
      this.warn(`Launch ${token.id} not kept`, error);
    }
  }

  private warn(what: string, error: unknown): void {
    this.logger.warn(
      `${what}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
