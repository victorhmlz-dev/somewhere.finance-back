import type { Prisma } from '../generated/prisma/client.js';
import type {
  CommunityMemberStatus,
  CommunityRole,
} from '../generated/prisma/enums.js';

type Db = Pick<Prisma.TransactionClient, 'communityMember' | 'user'>;

/** Where someone stands in a community; nulls when they never joined. */
export interface CommunityStanding {
  role: CommunityRole | null;
  status: CommunityMemberStatus | null;
  /** The owner, an active moderator, or one of Somewhere's admins. */
  canModerate: boolean;
  /** Somewhere's admins hold every privilege. */
  isAdmin: boolean;
}

export async function standingIn(
  db: Db,
  communityId: string,
  userId: string | undefined,
): Promise<CommunityStanding> {
  if (!userId) {
    return { role: null, status: null, canModerate: false, isAdmin: false };
  }
  const [member, user] = await Promise.all([
    db.communityMember.findUnique({
      where: { communityId_userId: { communityId, userId } },
      select: { role: true, status: true },
    }),
    db.user.findUnique({ where: { id: userId }, select: { role: true } }),
  ]);
  const isAdmin = user?.role === 'admin';
  const moderates =
    member?.status === 'active' &&
    (member.role === 'owner' || member.role === 'moderator');
  return {
    role: member?.role ?? null,
    status: member?.status ?? null,
    canModerate: isAdmin || moderates,
    isAdmin,
  };
}
