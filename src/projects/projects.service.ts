import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { normalizeAddress } from '../auth/wallet-signature.js';
import {
  LaunchHistoryService,
  normalizeCreator,
} from '../dev-score/launch-history.service.js';
import type { Project } from '../generated/prisma/client.js';
import { isUniqueViolation } from '../prisma/prisma-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MARKET_SOURCE, type MarketSource } from '../radar/market-source.js';
import type { RadarChain } from '../radar/radar-token.js';
import { SAFETY_SOURCE, type SafetySource } from '../radar/safety-source.js';
import { isIdentityVerified } from '../users/identity-level.js';

export interface ProjectView {
  id: string;
  chain: string;
  tokenAddress: string;
  name: string | null;
  symbol: string | null;
  /** The owner's wallet that created the token. */
  creatorAddress: string;
  createdAt: string;
}

/** Who claimed a token: shown next to it in the Radar. */
export interface ProjectOwner {
  handle: string;
  name: string;
  identityVerified: boolean;
}

const toView = (project: Project): ProjectView => ({
  id: project.id,
  chain: project.chain,
  tokenAddress: project.tokenAddress,
  name: project.name,
  symbol: project.symbol,
  creatorAddress: project.creatorAddress,
  createdAt: project.createdAt.toISOString(),
});

const familyOf = (chain: string) => (chain === 'solana' ? 'solana' : 'evm');

/**
 * Tokens claimed by their creators. A claim needs no review: it is accepted
 * only if the wallet that created the token, as the chain says, belongs to
 * the account. That wallet becomes public: the project ties it to the person.
 */
@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly history: LaunchHistoryService,
    @Inject(SAFETY_SOURCE) private readonly safety: SafetySource,
    @Inject(MARKET_SOURCE) private readonly market: MarketSource,
  ) {}

  async claim(
    userId: string,
    chain: RadarChain,
    address: string,
  ): Promise<ProjectView> {
    const tokenAddress = normalizeAddress(familyOf(chain), address);
    if (!tokenAddress) {
      throw new BadRequestException('That is not a token address');
    }
    const taken = await this.prisma.project.findUnique({
      where: { chain_tokenAddress: { chain, tokenAddress } },
    });
    if (taken) {
      throw new ConflictException('This token has already been claimed');
    }

    const launch = await this.history.creatorOf(chain, tokenAddress);
    const creator =
      launch?.creatorAddress ??
      (await this.safety(chain, tokenAddress).catch(() => null))
        ?.creatorAddress;
    if (!creator) {
      throw new UnprocessableEntityException(
        'The creator of this token could not be found. Try again later.',
      );
    }
    const wallet = await this.prisma.wallet.findFirst({
      where: { userId, address: normalizeCreator(creator) },
    });
    if (!wallet) {
      throw new ForbiddenException(
        'Only the account with the wallet that created this token can claim it',
      );
    }

    let name = launch?.name ?? null;
    let symbol = launch?.symbol ?? null;
    if (!name) {
      const update = await this.market
        .refresh(chain, [tokenAddress])
        .then((updates) => [...updates.values()][0])
        .catch(() => undefined);
      name = update?.name ?? null;
      symbol = update?.symbol ?? symbol;
    }

    try {
      const [project] = await this.prisma.$transaction([
        this.prisma.project.create({
          data: {
            ownerId: userId,
            chain,
            tokenAddress,
            creatorAddress: wallet.address,
            name,
            symbol,
          },
        }),
        this.prisma.wallet.update({
          where: { id: wallet.id },
          data: { isPublic: true },
        }),
      ]);
      return toView(project);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      throw new ConflictException('This token has already been claimed');
    }
  }

  /**
   * The team goes with the project. Its official community stays, no longer
   * official, and the team stops moderating it.
   */
  async unclaim(userId: string, projectId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const project = await tx.project.findFirst({
        where: { id: projectId, ownerId: userId },
        include: { members: true, community: { select: { id: true } } },
      });
      if (!project) throw new NotFoundException('Project not found');
      if (project.community) {
        await tx.communityMember.updateMany({
          where: {
            communityId: project.community.id,
            userId: { in: project.members.map((member) => member.userId) },
            role: 'moderator',
          },
          data: { role: 'member' },
        });
      }
      await tx.project.delete({ where: { id: projectId } });
    });
  }

  async ofUser(userId: string): Promise<ProjectView[]> {
    const projects = await this.prisma.project.findMany({
      where: { ownerId: userId },
      orderBy: { createdAt: 'desc' },
    });
    return projects.map(toView);
  }

  /** Of these tokens, who claimed each one, by "<chain>:<address>". */
  async ownersAmong(
    tokens: { chain: string; address: string }[],
  ): Promise<Map<string, ProjectOwner>> {
    const wanted = tokens.flatMap(({ chain, address }) => {
      const tokenAddress = normalizeAddress(familyOf(chain), address);
      return tokenAddress ? [{ chain, tokenAddress }] : [];
    });
    if (wanted.length === 0) return new Map();
    const projects = await this.prisma.project.findMany({
      where: { OR: wanted },
      include: { owner: true },
    });
    return new Map(
      projects.map(({ chain, tokenAddress, owner }) => [
        `${chain}:${tokenAddress}`,
        {
          handle: owner.handle,
          name: owner.name,
          identityVerified: isIdentityVerified(owner),
        },
      ]),
    );
  }
}
