import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type Page, toPage } from '../common/pagination.js';
import {
  type Community,
  Prisma,
  type Project,
  type User,
} from '../generated/prisma/client.js';
import type {
  CommunityJoinPolicy,
  CommunityMemberStatus,
  CommunityRole,
} from '../generated/prisma/enums.js';
import { isUniqueViolation } from '../prisma/prisma-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  promoteToModerator,
  TeamService,
  type TeamView,
} from '../projects/team.service.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { isIdentityVerified } from '../users/identity-level.js';
import { toUserSummary, type UserSummary } from '../users/user-profile.js';
import { standingIn } from './community-access.js';
import type {
  CreateCommunityDto,
  ListCommunitiesQueryDto,
  MembersQueryDto,
  UpdateCommunityDto,
} from './dto/community.dto.js';

/** Free communities one account can own. Official ones do not count. */
export const MAX_OWNED_COMMUNITIES = 5;

/** Who its members are, as shares of the active members. */
export interface CompositionView {
  members: number;
  identityVerified: number;
  humanVerified: number;
  /** 0 to 100, rounded down: never shows more trust than there is. */
  identityPercent: number;
  humanPercent: number;
}

export interface CommunityProjectView {
  id: string;
  chain: string;
  tokenAddress: string;
  name: string | null;
  symbol: string | null;
}

/** What the viewer can do in the community. */
export interface CommunityViewerView {
  status: CommunityMemberStatus | null;
  role: CommunityRole | null;
  canModerate: boolean;
  /** Requests waiting, for those who moderate; 0 for the rest. */
  pendingRequests: number;
}

export interface CommunityView {
  id: string;
  slug: string;
  name: string;
  description: string;
  avatar: string | null;
  banner: string | null;
  joinPolicy: CommunityJoinPolicy;
  official: boolean;
  project: CommunityProjectView | null;
  owner: UserSummary;
  createdAt: string;
  composition: CompositionView;
  /**
   * The project's team for an official community; for a free one, its
   * owner and moderators.
   */
  team: TeamView;
  viewer: CommunityViewerView | null;
}

export interface CommunityListItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  avatar: string | null;
  official: boolean;
  symbol: string | null;
  membersCount: number;
  identityPercent: number;
  viewerStatus: CommunityMemberStatus | null;
}

export interface CommunityMemberView extends UserSummary {
  role: CommunityRole;
  joinedAt: string;
}

interface CompositionRow {
  community_id: string;
  members: number;
  identity: number;
  human: number;
}

type CommunityRow = Community & { owner: User; project: Project | null };

const percent = (part: number, whole: number) =>
  whole === 0 ? 0 : Math.floor((part / whole) * 100);

const toComposition = (row?: CompositionRow): CompositionView => {
  const members = row?.members ?? 0;
  const identityVerified = row?.identity ?? 0;
  const humanVerified = row?.human ?? 0;
  return {
    members,
    identityVerified,
    humanVerified,
    identityPercent: percent(identityVerified, members),
    humanPercent: percent(humanVerified, members),
  };
};

const toProjectView = (project: Project): CommunityProjectView => ({
  id: project.id,
  chain: project.chain,
  tokenAddress: project.tokenAddress,
  name: project.name,
  symbol: project.symbol,
});

/**
 * Communities: free ones, created by anyone with a verified identity, and
 * official ones, of a claimed project, whose team moderates them. What makes
 * them worth joining is visible up front: how many members are verified
 * people, and the reputation of who runs them.
 */
@Injectable()
export class CommunitiesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly team: TeamService,
    private readonly uploads: UploadsService,
  ) {}

  async create(
    userId: string,
    dto: CreateCommunityDto,
  ): Promise<CommunityView> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    if (!isIdentityVerified(user)) {
      throw new ForbiddenException(
        'Only accounts with a verified identity can create a community',
      );
    }
    if (dto.avatar) await this.uploads.assertOwnImage(dto.avatar, 'avatar');
    if (dto.banner) await this.uploads.assertOwnImage(dto.banner, 'banner');

    let teamIds: string[] = [];
    if (dto.projectId) {
      const project = await this.prisma.project.findUnique({
        where: { id: dto.projectId },
        include: {
          community: { select: { id: true } },
          members: { where: { status: 'active' }, select: { userId: true } },
        },
      });
      if (!project || project.ownerId !== userId) {
        throw new NotFoundException('Project not found');
      }
      if (project.community) {
        throw new ConflictException('This project already has a community');
      }
      teamIds = project.members.map((member) => member.userId);
    } else {
      const owned = await this.prisma.community.count({
        where: { ownerId: userId, projectId: null },
      });
      if (owned >= MAX_OWNED_COMMUNITIES) {
        throw new ConflictException(
          `An account can own at most ${MAX_OWNED_COMMUNITIES} communities`,
        );
      }
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        const community = await tx.community.create({
          data: {
            slug: dto.slug,
            name: dto.name,
            description: dto.description ?? '',
            avatarUrl: dto.avatar,
            bannerUrl: dto.banner,
            joinPolicy: dto.joinPolicy ?? 'open',
            ownerId: userId,
            projectId: dto.projectId,
            membersCount: 1,
            members: { create: { userId, role: 'owner' } },
          },
        });
        // The project's team runs its official community
        for (const memberId of teamIds) {
          await promoteToModerator(tx, community.id, memberId);
        }
        await tx.auditLog.create({
          data: {
            actorId: userId,
            action: 'community.created',
            details: { communityId: community.id, projectId: dto.projectId },
          },
        });
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      throw new ConflictException('That address is taken');
    }
    return this.get(dto.slug, userId);
  }

  async update(
    userId: string,
    slug: string,
    dto: UpdateCommunityDto,
  ): Promise<CommunityView> {
    const community = await this.find(slug);
    const standing = await standingIn(this.prisma, community.id, userId);
    if (standing.role !== 'owner' && !standing.isAdmin) {
      throw new ForbiddenException('Only the owner can change the community');
    }
    if (dto.avatar) await this.uploads.assertOwnImage(dto.avatar, 'avatar');
    if (dto.banner) await this.uploads.assertOwnImage(dto.banner, 'banner');

    await this.prisma.$transaction(async (tx) => {
      await tx.community.update({
        where: { id: community.id },
        data: {
          name: dto.name,
          description: dto.description,
          avatarUrl: dto.avatar,
          bannerUrl: dto.banner,
          joinPolicy: dto.joinPolicy,
        },
      });
      // Opening the doors lets in everyone who was waiting
      if (dto.joinPolicy === 'open' && community.joinPolicy === 'approval') {
        const { count } = await tx.communityMember.updateMany({
          where: { communityId: community.id, status: 'pending' },
          data: { status: 'active' },
        });
        await tx.community.update({
          where: { id: community.id },
          data: { membersCount: { increment: count } },
        });
      }
    });
    return this.get(slug, userId);
  }

  async get(slug: string, viewerId?: string): Promise<CommunityView> {
    const community = await this.find(slug);
    const [compositions, team, standing] = await Promise.all([
      this.compositionsOf([community.id]),
      this.teamOf(community),
      standingIn(this.prisma, community.id, viewerId),
    ]);
    const pendingRequests = standing.canModerate
      ? await this.prisma.communityMember.count({
          where: { communityId: community.id, status: 'pending' },
        })
      : 0;
    return {
      id: community.id,
      slug: community.slug,
      name: community.name,
      description: community.description,
      avatar: community.avatarUrl,
      banner: community.bannerUrl,
      joinPolicy: community.joinPolicy,
      official: community.project !== null,
      project: community.project ? toProjectView(community.project) : null,
      owner: toUserSummary(community.owner),
      createdAt: community.createdAt.toISOString(),
      composition: toComposition(compositions.get(community.id)),
      team,
      viewer: viewerId
        ? {
            status: standing.status,
            role: standing.role,
            canModerate: standing.canModerate,
            pendingRequests,
          }
        : null,
    };
  }

  /** Official communities first, then the largest. */
  async list(
    query: ListCommunitiesQueryDto,
    viewerId?: string,
  ): Promise<{ items: CommunityListItem[] }> {
    const where: Prisma.CommunityWhereInput = {};
    if (query.q) {
      where.OR = [
        { name: { contains: query.q, mode: 'insensitive' } },
        { slug: { contains: query.q.toLowerCase() } },
      ];
    }
    if (query.mine) {
      if (!viewerId) return { items: [] };
      where.members = { some: { userId: viewerId, status: 'active' } };
    }
    const rows = await this.prisma.community.findMany({
      where,
      include: { project: true },
      orderBy: [{ membersCount: 'desc' }, { id: 'desc' }],
      take: query.limit,
    });
    rows.sort(
      (a, b) => Number(b.project !== null) - Number(a.project !== null),
    );

    const ids = rows.map((row) => row.id);
    const [compositions, memberships] = await Promise.all([
      this.compositionsOf(ids),
      viewerId
        ? this.prisma.communityMember.findMany({
            where: { userId: viewerId, communityId: { in: ids } },
            select: { communityId: true, status: true },
          })
        : Promise.resolve([]),
    ]);
    const statusOf = new Map(
      memberships.map((member) => [member.communityId, member.status]),
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        slug: row.slug,
        name: row.name,
        description: row.description,
        avatar: row.avatarUrl,
        official: row.project !== null,
        symbol: row.project?.symbol ?? null,
        membersCount: row.membersCount,
        identityPercent: toComposition(compositions.get(row.id))
          .identityPercent,
        viewerStatus: statusOf.get(row.id) ?? null,
      })),
    };
  }

  /**
   * Joins at once an open community; asks to join one that approves each
   * member. Someone banned cannot ask again.
   */
  async join(
    userId: string,
    slug: string,
  ): Promise<{ status: CommunityMemberStatus }> {
    const community = await this.find(slug);
    const member = await this.prisma.communityMember.findUnique({
      where: { communityId_userId: { communityId: community.id, userId } },
    });
    if (member?.status === 'banned') {
      throw new ForbiddenException('You were removed from this community');
    }
    if (member) return { status: member.status };

    const status = community.joinPolicy === 'open' ? 'active' : 'pending';
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.communityMember.create({
          data: { communityId: community.id, userId, status },
        });
        if (status === 'active') await this.count(tx, community.id, 1);
      });
    } catch (error) {
      // Two requests at once: the first one joined
      if (!isUniqueViolation(error)) throw error;
    }
    return { status };
  }

  /** Leaves, or withdraws a request. The owner cannot leave. */
  async leave(userId: string, slug: string): Promise<void> {
    const community = await this.find(slug);
    const member = await this.prisma.communityMember.findUnique({
      where: { communityId_userId: { communityId: community.id, userId } },
    });
    if (!member || member.status === 'banned') return;
    if (member.role === 'owner') {
      throw new ConflictException('The owner cannot leave the community');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.communityMember.delete({ where: { id: member.id } });
      if (member.status === 'active') await this.count(tx, community.id, -1);
    });
  }

  /**
   * Members, oldest first. Requests and bans are listed only to those who
   * moderate.
   */
  async members(
    slug: string,
    query: MembersQueryDto,
    viewerId?: string,
  ): Promise<Page<CommunityMemberView>> {
    const community = await this.find(slug);
    if (query.status !== 'active') {
      await this.assertModerator(community.id, viewerId);
    }
    const rows = await this.prisma.communityMember.findMany({
      where: { communityId: community.id, status: query.status },
      include: { user: true },
      orderBy: { id: 'asc' },
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    return toPage(rows, query.limit, (row) => ({
      ...toUserSummary(row.user),
      role: row.role,
      joinedAt: row.createdAt.toISOString(),
    }));
  }

  /** Approves or turns down a request to join. */
  async answerRequest(
    moderatorId: string,
    slug: string,
    handle: string,
    approve: boolean,
  ): Promise<void> {
    const community = await this.find(slug);
    await this.assertModerator(community.id, moderatorId);
    const member = await this.memberByHandle(community.id, handle);
    if (member?.status !== 'pending') {
      throw new NotFoundException('Request not found');
    }
    await this.prisma.$transaction(async (tx) => {
      if (approve) {
        await tx.communityMember.update({
          where: { id: member.id },
          data: { status: 'active' },
        });
        await this.count(tx, community.id, 1);
      } else {
        await tx.communityMember.delete({ where: { id: member.id } });
      }
    });
  }

  /**
   * Removes someone and keeps them from coming back. The owner is never
   * removed, and only the owner or an admin removes a moderator.
   */
  async ban(moderatorId: string, slug: string, handle: string): Promise<void> {
    const community = await this.find(slug);
    const standing = await this.assertModerator(community.id, moderatorId);
    const user = await this.userByHandle(handle);
    const member = await this.prisma.communityMember.findUnique({
      where: {
        communityId_userId: { communityId: community.id, userId: user.id },
      },
    });
    if (member?.role === 'owner') {
      throw new ForbiddenException('The owner cannot be removed');
    }
    if (
      member?.role === 'moderator' &&
      standing.role !== 'owner' &&
      !standing.isAdmin
    ) {
      throw new ForbiddenException('Only the owner can remove a moderator');
    }
    if (member?.status === 'banned') return;

    await this.prisma.$transaction(async (tx) => {
      if (member) {
        await tx.communityMember.update({
          where: { id: member.id },
          data: { status: 'banned', role: 'member' },
        });
        if (member.status === 'active') await this.count(tx, community.id, -1);
      } else {
        await tx.communityMember.create({
          data: {
            communityId: community.id,
            userId: user.id,
            status: 'banned',
          },
        });
      }
      await tx.auditLog.create({
        data: {
          actorId: moderatorId,
          action: 'community.member_banned',
          targetUserId: user.id,
          details: { communityId: community.id },
        },
      });
    });
  }

  /** Lets someone removed ask to join again. */
  async unban(
    moderatorId: string,
    slug: string,
    handle: string,
  ): Promise<void> {
    const community = await this.find(slug);
    await this.assertModerator(community.id, moderatorId);
    const member = await this.memberByHandle(community.id, handle);
    if (member?.status !== 'banned') return;
    await this.prisma.$transaction([
      this.prisma.communityMember.delete({ where: { id: member.id } }),
      this.prisma.auditLog.create({
        data: {
          actorId: moderatorId,
          action: 'community.member_unbanned',
          targetUserId: member.userId,
          details: { communityId: community.id },
        },
      }),
    ]);
  }

  /**
   * The owner makes an active member a moderator, or a moderator a member
   * again. In an official community the team moderates: its members change
   * only by changing the team.
   */
  async setRole(
    ownerId: string,
    slug: string,
    handle: string,
    role: 'moderator' | 'member',
  ): Promise<void> {
    const community = await this.find(slug);
    const standing = await standingIn(this.prisma, community.id, ownerId);
    if (standing.role !== 'owner' && !standing.isAdmin) {
      throw new ForbiddenException('Only the owner can choose moderators');
    }
    const member = await this.memberByHandle(community.id, handle);
    if (!member || member.status !== 'active') {
      throw new NotFoundException('Not a member of this community');
    }
    if (member.role === 'owner') {
      throw new ConflictException('The owner is always a moderator');
    }
    if (community.projectId) {
      const inTeam = await this.prisma.projectMember.count({
        where: {
          projectId: community.projectId,
          userId: member.userId,
          status: 'active',
        },
      });
      if (inTeam > 0) {
        throw new ConflictException(
          'Members of the team moderate the official community',
        );
      }
    }
    await this.prisma.$transaction([
      this.prisma.communityMember.update({
        where: { id: member.id },
        data: { role },
      }),
      this.prisma.auditLog.create({
        data: {
          actorId: ownerId,
          action:
            role === 'moderator'
              ? 'community.moderator_added'
              : 'community.moderator_removed',
          targetUserId: member.userId,
          details: { communityId: community.id },
        },
      }),
    ]);
  }

  private async teamOf(community: CommunityRow): Promise<TeamView> {
    if (community.projectId) return this.team.teamOf(community.projectId);
    const moderators = await this.prisma.communityMember.findMany({
      where: {
        communityId: community.id,
        status: 'active',
        role: 'moderator',
      },
      include: { user: true },
      orderBy: { id: 'asc' },
    });
    return this.team.reputationOf([
      { user: community.owner, isOwner: true, title: null },
      ...moderators.map((member) => ({
        user: member.user,
        isOwner: false,
        title: null,
      })),
    ]);
  }

  /** How many active members, verified identities and verified humans. */
  private async compositionsOf(
    ids: string[],
  ): Promise<Map<string, CompositionRow>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<CompositionRow[]>`
      SELECT
        m.community_id::text AS community_id,
        count(*)::int AS members,
        count(*) FILTER (WHERE u.identity_status = 'verified')::int AS identity,
        count(*) FILTER (
          WHERE u.identity_status <> 'restricted'
            AND (u.identity_status = 'verified' OR u.world_id_nullifier IS NOT NULL)
        )::int AS human
      FROM community_members m
      JOIN users u ON u.id = m.user_id
      WHERE m.community_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
        AND m.status = 'active'
      GROUP BY m.community_id
    `;
    return new Map(rows.map((row) => [row.community_id, row]));
  }

  private async find(slug: string): Promise<CommunityRow> {
    const community = await this.prisma.community.findUnique({
      where: { slug: slug.toLowerCase() },
      include: { owner: true, project: true },
    });
    if (!community) throw new NotFoundException('Community not found');
    return community;
  }

  private async assertModerator(communityId: string, userId?: string) {
    const standing = await standingIn(this.prisma, communityId, userId);
    if (!standing.canModerate) {
      throw new ForbiddenException('Only its moderators can do this');
    }
    return standing;
  }

  private async userByHandle(handle: string) {
    const user = await this.prisma.user.findUnique({
      where: { handle: handle.toLowerCase() },
      select: { id: true },
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  private async memberByHandle(communityId: string, handle: string) {
    const user = await this.userByHandle(handle);
    return this.prisma.communityMember.findUnique({
      where: { communityId_userId: { communityId, userId: user.id } },
    });
  }

  private count(
    tx: Prisma.TransactionClient,
    communityId: string,
    delta: 1 | -1,
  ) {
    return tx.community.update({
      where: { id: communityId },
      data: { membersCount: { increment: delta } },
    });
  }
}
