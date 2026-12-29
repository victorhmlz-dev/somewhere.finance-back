import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { DevScoreLevel } from '../dev-score/dev-score.js';
import { LaunchHistoryService } from '../dev-score/launch-history.service.js';
import type { Prisma, User } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { isIdentityVerified } from '../users/identity-level.js';
import { toUserSummary, type UserSummary } from '../users/user-profile.js';

/** Invited and active members together, the owner apart. */
export const MAX_TEAM_MEMBERS = 10;

/** Someone of a team, with what their launches say of them. */
export interface TeamMemberView extends UserSummary {
  /** The owner of the project, or the moderators' owner in a community. */
  isOwner: boolean;
  title: string | null;
  devScore: { score: number | null; level: DevScoreLevel | 'not-rated' };
  rugs: number;
  confirmedReports: number;
}

/**
 * A team at a glance. The reputation is the lowest Dev Score in it: one
 * member with rugs weighs on the whole project.
 */
export interface TeamView {
  members: TeamMemberView[];
  /** How many have a verified identity (Didit). */
  identityVerified: number;
  /** The lowest Dev Score of the team; null when nobody is rated. */
  lowestScore: number | null;
  lowestLevel: DevScoreLevel | 'not-rated';
  rugs: number;
}

/** An invitation to join a project's team, as the invited user sees it. */
export interface TeamInvitationView {
  projectId: string;
  chain: string;
  tokenAddress: string;
  name: string | null;
  symbol: string | null;
  owner: UserSummary;
  title: string | null;
  invitedAt: string;
}

/** A project someone is in the team of, without being its owner. */
export interface TeamMembershipView {
  projectId: string;
  chain: string;
  tokenAddress: string;
  name: string | null;
  symbol: string | null;
  owner: UserSummary;
  title: string | null;
}

/**
 * The team of a project: its owner invites accounts with a verified
 * identity, and each one accepts or not. Members of the team moderate the
 * project's official community, and their reputation is the project's.
 */
@Injectable()
export class TeamService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly history: LaunchHistoryService,
  ) {}

  /** Who is in the team of a project, owner first, and what that adds up to. */
  async teamOf(projectId: string): Promise<TeamView> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      include: {
        owner: true,
        members: {
          where: { status: 'active' },
          include: { user: true },
          orderBy: { joinedAt: 'asc' },
        },
      },
    });
    if (!project) throw new NotFoundException('Project not found');
    return this.reputationOf([
      { user: project.owner, isOwner: true, title: null },
      ...project.members.map((member) => ({
        user: member.user,
        isOwner: false,
        title: member.title,
      })),
    ]);
  }

  /** The reputation of a group of people: a project's team, or a community's. */
  async reputationOf(
    people: { user: User; isOwner: boolean; title: string | null }[],
  ): Promise<TeamView> {
    const wallets = await this.prisma.wallet.findMany({
      where: { userId: { in: people.map(({ user }) => user.id) } },
      select: { userId: true, address: true },
    });
    const members = await Promise.all(
      people.map(async ({ user, isOwner, title }) => {
        const own = wallets.filter((wallet) => wallet.userId === user.id);
        // Every wallet of the account counts, shown or hidden
        const history = await this.history.historyOf(
          own.map((wallet) => wallet.address),
          { listed: 0 },
        );
        const { score, level, stats } = history.devScore;
        return {
          ...toUserSummary(user),
          isOwner,
          title,
          devScore: { score, level },
          rugs: stats.rugs,
          confirmedReports: history.confirmedRugs,
        };
      }),
    );

    const rated = members.filter((member) => member.devScore.score !== null);
    const lowest = rated.reduce<TeamMemberView | null>(
      (worst, member) =>
        !worst || member.devScore.score! < worst.devScore.score!
          ? member
          : worst,
      null,
    );
    return {
      members,
      identityVerified: members.filter((member) => member.identityVerified)
        .length,
      lowestScore: lowest?.devScore.score ?? null,
      lowestLevel: lowest?.devScore.level ?? 'not-rated',
      rugs: members.reduce((sum, member) => sum + member.rugs, 0),
    };
  }

  /** The owner invites someone with a verified identity. */
  async invite(
    ownerId: string,
    projectId: string,
    handle: string,
    title?: string,
  ): Promise<void> {
    const project = await this.ownProject(ownerId, projectId);
    const user = await this.prisma.user.findUnique({
      where: { handle: handle.toLowerCase() },
    });
    if (!user) throw new NotFoundException('User not found');
    if (user.id === project.ownerId) {
      throw new ConflictException('The owner is already in the team');
    }
    if (!isIdentityVerified(user)) {
      throw new ConflictException(
        'Only accounts with a verified identity can join a team',
      );
    }
    const taken = await this.prisma.projectMember.count({
      where: { projectId },
    });
    if (taken >= MAX_TEAM_MEMBERS) {
      throw new ConflictException(
        `A team has at most ${MAX_TEAM_MEMBERS} members besides its owner`,
      );
    }
    const existing = await this.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId: user.id } },
    });
    if (existing) {
      throw new ConflictException(
        existing.status === 'active'
          ? 'This account is already in the team'
          : 'This account is already invited',
      );
    }
    await this.prisma.$transaction([
      this.prisma.projectMember.create({
        data: { projectId, userId: user.id, title: title || null },
      }),
      this.prisma.auditLog.create({
        data: {
          actorId: ownerId,
          action: 'team.invited',
          targetUserId: user.id,
          details: { projectId },
        },
      }),
    ]);
  }

  /**
   * The invited user accepts or declines. Accepting makes them a moderator
   * of the project's official community, if it has one.
   */
  async respond(
    userId: string,
    projectId: string,
    accept: boolean,
  ): Promise<void> {
    const invitation = await this.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId } },
      include: { user: true },
    });
    if (!invitation || invitation.status !== 'invited') {
      throw new NotFoundException('Invitation not found');
    }
    if (!accept) {
      await this.prisma.projectMember.delete({
        where: { projectId_userId: { projectId, userId } },
      });
      return;
    }
    // The identity may have been lost since the invitation
    if (!isIdentityVerified(invitation.user)) {
      throw new ConflictException(
        'Only accounts with a verified identity can join a team',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.projectMember.update({
        where: { projectId_userId: { projectId, userId } },
        data: { status: 'active', joinedAt: new Date() },
      });
      const community = await tx.community.findUnique({
        where: { projectId },
        select: { id: true },
      });
      if (community) await promoteToModerator(tx, community.id, userId);
      await tx.auditLog.create({
        data: {
          actorId: userId,
          action: 'team.joined',
          targetUserId: userId,
          details: { projectId },
        },
      });
    });
  }

  /**
   * Takes someone out of the team: the owner can take anyone, and each
   * member can leave. They stay in the official community, as a member.
   */
  async remove(
    actorId: string,
    projectId: string,
    handle: string,
  ): Promise<void> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
    });
    if (!project) throw new NotFoundException('Project not found');
    const user = await this.prisma.user.findUnique({
      where: { handle: handle.toLowerCase() },
      select: { id: true },
    });
    if (!user) throw new NotFoundException('User not found');
    if (actorId !== project.ownerId && actorId !== user.id) {
      throw new ForbiddenException('Only the owner can change the team');
    }
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.projectMember.deleteMany({
        where: { projectId, userId: user.id },
      });
      if (count === 0) throw new NotFoundException('Not in the team');
      const community = await tx.community.findUnique({
        where: { projectId },
        select: { id: true },
      });
      if (community) {
        await tx.communityMember.updateMany({
          where: {
            communityId: community.id,
            userId: user.id,
            role: 'moderator',
          },
          data: { role: 'member' },
        });
      }
      await tx.auditLog.create({
        data: {
          actorId,
          action: actorId === user.id ? 'team.left' : 'team.removed',
          targetUserId: user.id,
          details: { projectId },
        },
      });
    });
  }

  /** The owner's view of the team: active members and open invitations. */
  async manage(ownerId: string, projectId: string) {
    await this.ownProject(ownerId, projectId);
    const rows = await this.prisma.projectMember.findMany({
      where: { projectId },
      include: { user: true },
      orderBy: { createdAt: 'asc' },
    });
    return {
      items: rows.map((row) => ({
        ...toUserSummary(row.user),
        status: row.status,
        title: row.title,
      })),
    };
  }

  /** The invitations a user has not answered yet. */
  async invitationsOf(userId: string): Promise<TeamInvitationView[]> {
    const rows = await this.prisma.projectMember.findMany({
      where: { userId, status: 'invited' },
      include: { project: { include: { owner: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(({ project, title, createdAt }) => ({
      ...projectFields(project),
      owner: toUserSummary(project.owner),
      title,
      invitedAt: createdAt.toISOString(),
    }));
  }

  /** The projects a user is in the team of, as a member. */
  async membershipsOf(userId: string): Promise<TeamMembershipView[]> {
    const rows = await this.prisma.projectMember.findMany({
      where: { userId, status: 'active' },
      include: { project: { include: { owner: true } } },
      orderBy: { joinedAt: 'desc' },
    });
    return rows.map(({ project, title }) => ({
      ...projectFields(project),
      owner: toUserSummary(project.owner),
      title,
    }));
  }

  private async ownProject(ownerId: string, projectId: string) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
    });
    if (!project) throw new NotFoundException('Project not found');
    if (project.ownerId !== ownerId) {
      throw new ForbiddenException('Only the owner can change the team');
    }
    return project;
  }
}

const projectFields = (project: {
  id: string;
  chain: string;
  tokenAddress: string;
  name: string | null;
  symbol: string | null;
}) => ({
  projectId: project.id,
  chain: project.chain,
  tokenAddress: project.tokenAddress,
  name: project.name,
  symbol: project.symbol,
});

/**
 * Makes someone a moderator of a community, joining it if they were not in
 * it. Never touches its owner, and lifts a ban: the team vouches for them.
 */
export async function promoteToModerator(
  tx: Prisma.TransactionClient,
  communityId: string,
  userId: string,
): Promise<void> {
  const member = await tx.communityMember.findUnique({
    where: { communityId_userId: { communityId, userId } },
  });
  if (member?.role === 'owner') return;
  if (member) {
    await tx.communityMember.update({
      where: { id: member.id },
      data: { role: 'moderator', status: 'active' },
    });
  } else {
    await tx.communityMember.create({
      data: { communityId, userId, role: 'moderator' },
    });
  }
  if (member?.status !== 'active') {
    await tx.community.update({
      where: { id: communityId },
      data: { membersCount: { increment: 1 } },
    });
  }
}
