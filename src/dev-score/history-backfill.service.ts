import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MARKET_SOURCE, type MarketSource } from '../radar/market-source.js';
import type { RadarChain } from '../radar/radar-token.js';
import { CREATION_SOURCE, type CreationSource } from './creation-source.js';
import { LaunchHistoryService } from './launch-history.service.js';

const RUN_EVERY_MS = 5 * 60_000;
/** Wallets read per run: each costs a few calls to the source. */
const WALLETS_PER_RUN = 10;
/** A wallet is read again after this long, for what it launched since. */
const RESCAN_AFTER_MS = 30 * 24 * 60 * 60_000;
/** The market is asked about this many contracts at a time. */
const MARKET_BATCH = 30;

/**
 * Reads the whole history of the wallets linked to accounts, so the Dev
 * Score of a person counts the tokens they launched before Somewhere. Only
 * contracts the market knows as tokens are kept, as launches not seen from
 * the start: what became of them is decided by following them, like those
 * the Radar lists.
 */
@Injectable()
export class HistoryBackfillService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(HistoryBackfillService.name);
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly history: LaunchHistoryService,
    @Inject(CREATION_SOURCE) private readonly creations: CreationSource,
    @Inject(MARKET_SOURCE) private readonly market: MarketSource,
  ) {}

  onApplicationBootstrap() {
    if (!this.config.get('LAUNCH_TRACKING_ENABLED', { infer: true })) return;
    if (this.creations.chains.length === 0) return;
    const run = async () => {
      try {
        await this.scanNext();
      } catch (error) {
        this.logger.warn(
          `Wallet histories not read: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (!this.stopped) this.timer = setTimeout(run, RUN_EVERY_MS);
    };
    this.timer = setTimeout(run, RUN_EVERY_MS);
  }

  onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** Reads the next wallets never read, or read long ago, on every network. */
  async scanNext(now = new Date()): Promise<number> {
    let scanned = 0;
    for (const chain of this.creations.chains) {
      const family = chain === 'solana' ? 'solana' : 'evm';
      const due = await this.prisma.$queryRaw<{ address: string }[]>`
        SELECT w.address FROM wallets w
        LEFT JOIN wallet_history_scans s
          ON s.chain = ${chain} AND s.address = w.address
        WHERE w.family = ${family}::"WalletFamily"
          AND (s.scanned_at IS NULL OR s.scanned_at < ${new Date(now.getTime() - RESCAN_AFTER_MS)})
        ORDER BY s.scanned_at ASC NULLS FIRST, w.created_at ASC
        LIMIT ${WALLETS_PER_RUN}`;
      for (const { address } of due) {
        if (this.stopped) return scanned;
        if (await this.scan(chain, address, now)) scanned++;
      }
    }
    return scanned;
  }

  /**
   * Makes sure the whole history of a wallet was read on every network the
   * source covers, before the wallet leaves an account: otherwise unlinking
   * it soon enough would wash its old launches. False if the source could
   * not answer for some network.
   */
  async ensureRead(family: 'evm' | 'solana', address: string) {
    for (const chain of this.creations.chains) {
      if ((chain === 'solana' ? 'solana' : 'evm') !== family) continue;
      const done = await this.prisma.walletHistoryScan.findUnique({
        where: { chain_address: { chain, address } },
        select: { id: true },
      });
      if (done) continue;
      try {
        if (!(await this.scan(chain, address))) return false;
      } catch (error) {
        this.logger.warn(
          `History of a wallet not read: ${error instanceof Error ? error.message : String(error)}`,
        );
        return false;
      }
    }
    return true;
  }

  /** Reads one wallet on one network. False if the source could not answer. */
  async scan(chain: RadarChain, address: string, now = new Date()) {
    const created = await this.creations.creationsBy(chain, address);
    if (!created) return false;

    // Of the contracts it deployed, only the ones traded as tokens
    const tokens: {
      address: string;
      launchedAt: string;
      marketCapUsd: number | null;
    }[] = [];
    for (let start = 0; start < created.length; start += MARKET_BATCH) {
      const batch = created.slice(start, start + MARKET_BATCH);
      const known = await this.market.refresh(
        chain,
        batch.map((creation) => creation.address),
      );
      for (const creation of batch) {
        const update = known.get(creation.address);
        if (!update) continue;
        tokens.push({
          address: creation.address,
          launchedAt: creation.createdAt.toISOString(),
          marketCapUsd: update.marketCapUsd ?? null,
        });
      }
    }
    await this.history.recordListed(chain, address, tokens);
    await this.prisma.walletHistoryScan.upsert({
      where: { chain_address: { chain, address } },
      create: { chain, address, found: tokens.length, scannedAt: now },
      update: { found: tokens.length, scannedAt: now },
    });
    return true;
  }
}
