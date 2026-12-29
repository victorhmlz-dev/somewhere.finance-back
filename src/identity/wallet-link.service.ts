import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { generateSiweNonce } from 'viem/siwe';
import {
  buildSignInMessage,
  linkStatement,
  normalizeAddress,
  primaryStatement,
  verifyWalletSignature,
} from '../auth/wallet-signature.js';
import type { Env } from '../config/env.js';
import { HistoryBackfillService } from '../dev-score/history-backfill.service.js';
import type { WalletFamily } from '../generated/prisma/enums.js';
import { isUniqueViolation } from '../prisma/prisma-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toOwnProfile } from '../users/user-profile.js';
import { MAX_WALLETS, walletLimitMessage } from './wallet-rules.js';

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const ETHEREUM_MAINNET = 1;

/**
 * Links more wallets to an account, each proved by a signature of the
 * wallet itself, so the footprint of every wallet counts for its person.
 * A wallet belongs to one account only.
 */
@Injectable()
export class WalletLinkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly backfill: HistoryBackfillService,
  ) {}

  /** The message the wallet has to sign to join the account. */
  async challenge(
    userId: string,
    family: WalletFamily,
    rawAddress: string,
    chainId?: number,
  ) {
    const address = normalizeAddress(family, rawAddress);
    if (!address) {
      throw new BadRequestException(`Invalid ${family} wallet address`);
    }
    await this.assertCanLink(userId, family, address);

    const { handle } = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { handle: true },
    });
    const front = new URL(this.config.get('FRONT_URL', { infer: true }));
    const nonce = generateSiweNonce();
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + CHALLENGE_TTL_MS);
    const message = buildSignInMessage({
      family,
      address,
      domain: front.host,
      uri: front.origin,
      chainId: chainId ?? ETHEREUM_MAINNET,
      nonce,
      issuedAt,
      expiresAt,
      statement: linkStatement(handle),
    });

    await this.prisma.$transaction([
      this.prisma.authChallenge.deleteMany({
        where: { userId, expiresAt: { lt: issuedAt } },
      }),
      this.prisma.authChallenge.create({
        data: { nonce, family, address, message, expiresAt, userId },
      }),
    ]);
    return { nonce, message, expiresAt: expiresAt.toISOString() };
  }

  /** Links the wallet that signed the challenge. Returns the own profile. */
  async link(userId: string, nonce: string, signature: string) {
    const challenge = await this.prisma.authChallenge.findUnique({
      where: { nonce },
    });
    // Only a link challenge this account asked for, once, in time
    if (
      !challenge ||
      challenge.userId !== userId ||
      challenge.newPrimaryWalletId ||
      challenge.usedAt ||
      challenge.expiresAt <= new Date()
    ) {
      throw new UnauthorizedException('Challenge is invalid or has expired');
    }
    const isValid = await verifyWalletSignature({
      family: challenge.family,
      address: challenge.address,
      message: challenge.message,
      signature,
    });
    if (!isValid) throw new UnauthorizedException('Invalid signature');

    const consumed = await this.prisma.authChallenge.updateMany({
      where: { id: challenge.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (consumed.count !== 1) {
      throw new UnauthorizedException('Challenge is invalid or has expired');
    }

    await this.assertCanLink(userId, challenge.family, challenge.address);
    try {
      await this.prisma.wallet.create({
        data: {
          userId,
          family: challenge.family,
          address: challenge.address,
        },
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      throw new ConflictException('This wallet belongs to another account');
    }
    return this.ownProfile(userId);
  }

  /**
   * Takes a wallet out of the account. Not one that launched tokens: its
   * history would leave with it, so a rug could be washed away. Those can
   * only be hidden.
   */
  async unlink(userId: string, family: WalletFamily, rawAddress: string) {
    const address = normalizeAddress(family, rawAddress);
    const wallet = address
      ? await this.prisma.wallet.findUnique({
          where: { family_address: { family, address } },
        })
      : null;
    if (!wallet || wallet.userId !== userId) {
      throw new NotFoundException('Wallet not found');
    }
    if (wallet.isPrimary) {
      throw new ConflictException('The main wallet of the account stays');
    }
    // What it launched before Somewhere has to be on record first
    if (!(await this.backfill.ensureRead(wallet.family, wallet.address))) {
      throw new ServiceUnavailableException(
        'The history of this wallet could not be read yet. Try again later.',
      );
    }
    const [launched, projects] = await Promise.all([
      this.prisma.tokenLaunch.count({
        where: { creatorAddress: wallet.address },
      }),
      this.prisma.project.count({
        where: { creatorAddress: wallet.address },
      }),
    ]);
    if (launched + projects > 0) {
      throw new ConflictException(
        'A wallet that launched tokens stays linked: its history is part of your reputation. You can hide it.',
      );
    }
    await this.prisma.wallet.delete({ where: { id: wallet.id } });
    return this.ownProfile(userId);
  }

  private async assertCanLink(
    userId: string,
    family: WalletFamily,
    address: string,
  ) {
    const [owner, count] = await Promise.all([
      this.prisma.wallet.findUnique({
        where: { family_address: { family, address } },
        select: { userId: true },
      }),
      this.prisma.wallet.count({ where: { userId } }),
    ]);
    if (owner?.userId === userId) {
      throw new ConflictException('This wallet is already linked');
    }
    if (owner) {
      throw new ConflictException('This wallet belongs to another account');
    }
    if (count >= MAX_WALLETS) {
      throw new ConflictException(walletLimitMessage());
    }
  }

  /**
   * The message the main wallet signs to hand its place to another wallet
   * of the account (`family`, `address`; `chainId` is the main wallet's). The main wallet signs, not the session: whoever holds a
   * stolen session cannot make their own wallet the one that signs in.
   */
  async primaryChallenge(
    userId: string,
    family: WalletFamily,
    rawAddress: string,
    chainId?: number,
  ) {
    const address = normalizeAddress(family, rawAddress);
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { handle: true, wallets: true },
    });
    const next = user.wallets.find(
      (wallet) => wallet.family === family && wallet.address === address,
    );
    if (!next) throw new NotFoundException('Wallet not found');
    if (next.isPrimary) {
      throw new ConflictException('This is already the main wallet');
    }
    const main = user.wallets.find((wallet) => wallet.isPrimary);
    if (!main) throw new ConflictException('The account has no main wallet');

    const front = new URL(this.config.get('FRONT_URL', { infer: true }));
    const nonce = generateSiweNonce();
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + CHALLENGE_TTL_MS);
    const message = buildSignInMessage({
      family: main.family,
      address: main.address,
      domain: front.host,
      uri: front.origin,
      // The chain the main wallet is connected to, as for a link
      chainId: chainId ?? ETHEREUM_MAINNET,
      nonce,
      issuedAt,
      expiresAt,
      statement: primaryStatement(user.handle, next.address),
    });

    await this.prisma.$transaction([
      this.prisma.authChallenge.deleteMany({
        where: { userId, expiresAt: { lt: issuedAt } },
      }),
      this.prisma.authChallenge.create({
        data: {
          nonce,
          family: main.family,
          address: main.address,
          message,
          expiresAt,
          userId,
          newPrimaryWalletId: next.id,
        },
      }),
    ]);
    return {
      nonce,
      message,
      expiresAt: expiresAt.toISOString(),
      signer: { family: main.family, address: main.address },
    };
  }

  /** Makes another wallet the main one, once the main wallet signed it. */
  async setPrimary(userId: string, nonce: string, signature: string) {
    const challenge = await this.prisma.authChallenge.findUnique({
      where: { nonce },
    });
    if (
      !challenge ||
      challenge.userId !== userId ||
      !challenge.newPrimaryWalletId ||
      challenge.usedAt ||
      challenge.expiresAt <= new Date()
    ) {
      throw new UnauthorizedException('Challenge is invalid or has expired');
    }
    const isValid = await verifyWalletSignature({
      family: challenge.family,
      address: challenge.address,
      message: challenge.message,
      signature,
    });
    if (!isValid) throw new UnauthorizedException('Invalid signature');

    const consumed = await this.prisma.authChallenge.updateMany({
      where: { id: challenge.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (consumed.count !== 1) {
      throw new UnauthorizedException('Challenge is invalid or has expired');
    }

    const nextId = challenge.newPrimaryWalletId;
    await this.prisma.$transaction(async (tx) => {
      // The wallet that signed must still be the main one, and the new one
      // still of the account: either may have changed since the challenge
      const demoted = await tx.wallet.updateMany({
        where: {
          userId,
          family: challenge.family,
          address: challenge.address,
          isPrimary: true,
        },
        data: { isPrimary: false },
      });
      const promoted = await tx.wallet.updateMany({
        where: { id: nextId, userId },
        data: { isPrimary: true },
      });
      if (demoted.count !== 1 || promoted.count !== 1) {
        throw new ConflictException(
          'The wallets of the account changed meanwhile. Try again.',
        );
      }
    });
    return this.ownProfile(userId);
  }

  private async ownProfile(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { wallets: { orderBy: { createdAt: 'asc' } } },
    });
    return toOwnProfile(user);
  }
}
