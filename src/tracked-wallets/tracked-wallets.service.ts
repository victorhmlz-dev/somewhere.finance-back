import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { formatUnits } from 'viem';
import { normalizeAddress } from '../auth/wallet-signature.js';
import { PricesService } from '../balances/prices.service.js';
import type { WalletFamily } from '../generated/prisma/enums.js';
import { isUniqueViolation } from '../prisma/prisma-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { TrackWalletDto } from './dto/tracked-wallet.dto.js';
import {
  type NetworkAsset,
  WALLET_NETWORKS,
  type WalletNetwork,
} from './wallet-networks.js';
import { WALLET_READER, type WalletReader } from './wallet-reader.js';

const MAX_TRACKED_WALLETS = 10;
/** How long what a wallet holds is reused before reading the network again. */
const HOLDINGS_TTL_MS = 60_000;
/** Wallets kept in memory at most. */
const MAX_CACHED = 5_000;

export interface FollowedWallet {
  id: string;
  family: WalletFamily;
  address: string;
  label: string;
  /** The account signs in with it, so it cannot be removed from here. */
  isOwn: boolean;
}

export interface Holding {
  walletId: string;
  networkKey: string;
  asset: NetworkAsset;
  /** In the asset's smallest unit. */
  amount: string;
  /** Null when there is no price for it now. */
  usd: number | null;
}

export interface Portfolio {
  totalUsd: number;
  wallets: (FollowedWallet & { totalUsd: number })[];
  holdings: Holding[];
  /** Networks that did not answer: what they hold is missing. */
  unavailable: string[];
  updatedAt: string;
}

const sumUsd = (holdings: Holding[]) =>
  holdings.reduce((total, { usd }) => total + (usd ?? 0), 0);

/**
 * The wallets someone looks at together: the ones they sign in with and the
 * addresses they add. Only reading: no signature, no permission, and an
 * address added here proves nothing about who owns it. Nobody else sees the
 * list. Balances are read from the networks and never stored.
 */
@Injectable()
export class TrackedWalletsService {
  private readonly logger = new Logger(TrackedWalletsService.name);
  private readonly cache = new Map<string, { at: number; amounts: bigint[] }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly prices: PricesService,
    @Inject(WALLET_READER) private readonly readWallet: WalletReader,
    private readonly config: ConfigService,
  ) {}

  async list(userId: string): Promise<FollowedWallet[]> {
    const order = { orderBy: { id: 'asc' as const } };
    const [own, tracked] = await Promise.all([
      this.prisma.wallet.findMany({ where: { userId }, ...order }),
      this.prisma.trackedWallet.findMany({ where: { userId }, ...order }),
    ]);
    const ownAddresses = new Set(own.map((wallet) => wallet.address));
    return [
      ...own.map(({ id, family, address }) => ({
        id,
        family,
        address,
        label: '',
        isOwn: true,
      })),
      // Added before signing in with it: shown, and counted, once
      ...tracked
        .filter((wallet) => !ownAddresses.has(wallet.address))
        .map(({ id, family, address, label }) => ({
          id,
          family,
          address,
          label,
          isOwn: false,
        })),
    ];
  }

  async add(
    userId: string,
    { address, label }: TrackWalletDto,
  ): Promise<FollowedWallet> {
    const family: WalletFamily = address.startsWith('0x') ? 'evm' : 'solana';
    const normalized = normalizeAddress(family, address);
    if (!normalized) {
      throw new BadRequestException('That is not a valid wallet address');
    }
    const wallets = await this.list(userId);
    if (wallets.some((wallet) => wallet.address === normalized)) {
      throw new ConflictException('You already follow that wallet');
    }
    if (wallets.filter((w) => !w.isOwn).length >= MAX_TRACKED_WALLETS) {
      throw new BadRequestException(
        `You can follow up to ${MAX_TRACKED_WALLETS} wallets`,
      );
    }

    try {
      const { id } = await this.prisma.trackedWallet.create({
        data: { userId, family, address: normalized, label },
      });
      return { id, family, address: normalized, label, isOwn: false };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      throw new ConflictException('You already follow that wallet');
    }
  }

  async remove(userId: string, id: string): Promise<void> {
    const { count } = await this.prisma.trackedWallet.deleteMany({
      where: { id, userId },
    });
    if (count === 0) throw new NotFoundException('Wallet not found');
  }

  async portfolio(userId: string): Promise<Portfolio> {
    const wallets = await this.list(userId);
    const unavailable = new Set<string>();
    const priceIds = WALLET_NETWORKS.flatMap(({ assets }) =>
      assets.flatMap(({ priceId }) => priceId ?? []),
    );
    const [prices, holdings] = await Promise.all([
      this.prices.usdPrices(priceIds),
      Promise.all(
        wallets.flatMap((wallet) =>
          WALLET_NETWORKS.filter(({ family }) => family === wallet.family).map(
            async (network) => {
              const amounts = await this.amountsOf(network, wallet.address);
              if (!amounts) unavailable.add(network.key);
              return { wallet, network, amounts: amounts ?? [] };
            },
          ),
        ),
      ),
    ]);

    const items = holdings
      .flatMap(({ wallet, network, amounts }) =>
        amounts.flatMap((amount, index): Holding[] => {
          if (amount === 0n) return [];
          const asset = network.assets[index];
          const price = asset.priceId ? prices.get(asset.priceId) : 1;
          return [
            {
              walletId: wallet.id,
              networkKey: network.key,
              asset,
              amount: amount.toString(),
              usd:
                price === undefined
                  ? null
                  : Number(formatUnits(amount, asset.decimals)) * price,
            },
          ];
        }),
      )
      .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1));

    return {
      totalUsd: sumUsd(items),
      wallets: wallets.map((wallet) => ({
        ...wallet,
        totalUsd: sumUsd(items.filter((item) => item.walletId === wallet.id)),
      })),
      holdings: items,
      unavailable: [...unavailable],
      updatedAt: new Date().toISOString(),
    };
  }

  /** What a wallet holds of each asset, or null if the network is down. */
  private async amountsOf(
    network: WalletNetwork,
    address: string,
  ): Promise<bigint[] | null> {
    const key = `${network.key}:${address}`;
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < HOLDINGS_TTL_MS) {
      return cached.amounts;
    }

    const rpcUrl =
      this.config.get<string>(network.rpcVariable) || network.publicRpcUrl;
    try {
      const amounts = await this.readWallet(network, rpcUrl, address);
      if (this.cache.size >= MAX_CACHED) this.cache.clear();
      this.cache.set(key, { at: Date.now(), amounts });
      return amounts;
    } catch (error) {
      // The address of the node may carry its key
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Wallet not read on ${network.key}: ${message.split('\n')[0].replaceAll(rpcUrl, '<node URL>')}`,
      );
      return null;
    }
  }
}
