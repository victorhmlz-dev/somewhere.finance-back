import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { DevScore, DevScoreLevel } from '../dev-score/dev-score.js';
import {
  LaunchHistoryService,
  type LaunchView,
} from '../dev-score/launch-history.service.js';
import type { WalletFamily } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  ProjectsService,
  type ProjectView,
} from '../projects/projects.service.js';
import {
  TeamService,
  type TeamMembershipView,
} from '../projects/team.service.js';
import {
  isHumanVerified,
  isIdentityVerified,
  isWorldIdVerified,
} from '../users/identity-level.js';
import { toUserSummary, type UserSummary } from '../users/user-profile.js';

/**
 * Who someone is on chain: the wallets they chose to show, how reliable
 * their launches made them, and the projects they created.
 */
export interface IdentityView {
  handle: string;
  identityVerified: boolean;
  humanVerified: boolean;
  worldIdVerified: boolean;
  /** The Somewhere badge. */
  verified: boolean;
  joinedAt: string;
  wallets: { family: WalletFamily; address: string }[];
  /** From the launches of every wallet of the account, shown or not. */
  devScore: DevScore;
  /** Only the launches of the wallets shown. */
  launches: LaunchView[];
  projects: ProjectView[];
  /** Projects of others whose team they are in. */
  teams: TeamMembershipView[];
}

/**
 * How far someone can be trusted, in a few figures: what the card beside
 * every author shows. Everything comes from the database, so it is cheap.
 */
export interface TrustView extends UserSummary {
  joinedAt: string;
  followersCount: number;
  devScore: { score: number | null; level: DevScoreLevel | 'not-rated' };
  /** Tokens created by any wallet of the account, hidden ones included. */
  launches: number;
  /** Pulled liquidity, or confirmed by moderators. */
  rugs: number;
  /** Rugs confirmed by moderators from users' reports. */
  confirmedReports: number;
  /** Wallets shown on the profile. */
  wallets: number;
  projects: number;
}

@Injectable()
export class IdentityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly history: LaunchHistoryService,
    private readonly projects: ProjectsService,
    private readonly team: TeamService,
  ) {}

  async of(handle: string): Promise<IdentityView> {
    const user = await this.prisma.user.findUnique({
      where: { handle: handle.toLowerCase() },
      include: { wallets: { orderBy: { createdAt: 'asc' } } },
    });
    if (!user) throw new NotFoundException('User not found');

    const shown = user.wallets.filter((wallet) => wallet.isPublic);
    // Hiding a wallet never hides its rugs: the score counts them all
    const [all, visible, projects, teams] = await Promise.all([
      this.history.historyOf(
        user.wallets.map((wallet) => wallet.address),
        {
          listed: 0,
        },
      ),
      shown.length > 0
        ? this.history.historyOf(shown.map((wallet) => wallet.address))
        : Promise.resolve({ launches: [] as LaunchView[] }),
      this.projects.ofUser(user.id),
      this.team.membershipsOf(user.id),
    ]);
    return {
      handle: user.handle,
      identityVerified: isIdentityVerified(user),
      humanVerified: isHumanVerified(user),
      worldIdVerified: isWorldIdVerified(user),
      verified: user.verified && isIdentityVerified(user),
      joinedAt: user.createdAt.toISOString(),
      wallets: shown.map(({ family, address }) => ({ family, address })),
      devScore: all.devScore,
      launches: visible.launches,
      projects,
      teams,
    };
  }

  async trustOf(handle: string): Promise<TrustView> {
    const user = await this.prisma.user.findUnique({
      where: { handle: handle.toLowerCase() },
      include: { wallets: true },
    });
    if (!user) throw new NotFoundException('User not found');

    const [history, projects] = await Promise.all([
      this.history.historyOf(
        user.wallets.map((wallet) => wallet.address),
        { listed: 0 },
      ),
      this.prisma.project.count({ where: { ownerId: user.id } }),
    ]);
    const { score, level, stats } = history.devScore;
    return {
      ...toUserSummary(user),
      joinedAt: user.createdAt.toISOString(),
      followersCount: user.followersCount,
      devScore: { score, level },
      launches: stats.launches,
      rugs: stats.rugs,
      confirmedReports: history.confirmedRugs,
      wallets: user.wallets.filter((wallet) => wallet.isPublic).length,
      projects,
    };
  }

  /** Shows or hides one of the user's wallets on their profile. */
  async setWalletVisibility(
    userId: string,
    address: string,
    isPublic: boolean,
  ): Promise<void> {
    const wallets = await this.prisma.wallet.findMany({ where: { userId } });
    const wallet = wallets.find(
      (candidate) =>
        candidate.address === address ||
        (candidate.family === 'evm' &&
          candidate.address === address.toLowerCase()),
    );
    if (!wallet) throw new NotFoundException('Wallet not found');
    if (!isPublic) {
      const project = await this.prisma.project.findFirst({
        where: { ownerId: userId, creatorAddress: wallet.address },
      });
      if (project) {
        throw new ConflictException(
          'This wallet created one of your projects: remove the project to hide it',
        );
      }
    }
    await this.prisma.wallet.update({
      where: { id: wallet.id },
      data: { isPublic },
    });
  }
}
