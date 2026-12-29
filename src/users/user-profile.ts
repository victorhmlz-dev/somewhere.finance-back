import type { User, Wallet } from '../generated/prisma/client.js';
import {
  isHumanVerified,
  isIdentityVerified,
  isWorldIdVerified,
} from './identity-level.js';

/** A user as shown in lists: followers, following, post authors. */
export interface UserSummary {
  id: string;
  name: string;
  handle: string;
  avatar: string | null;
  verified: boolean;
  /**
   * Whether a document proves who the person is (Didit). Says
   * nothing of reliability.
   */
  identityVerified: boolean;
  /** Whether the account is one unique human (World ID, or an identity). */
  humanVerified: boolean;
  /** Whether World ID proved it, whatever the identity: its own badge. */
  worldIdVerified: boolean;
  bio: string;
}

/** A user as the front expects it (see `currentUserData.js` in the front). */
export interface UserProfile extends UserSummary {
  /** The wide image at the top of the profile. */
  banner: string | null;
  walletAddress: string | null;
  joinedAt: string;
  followingCount: number;
  followersCount: number;
}

export function toUserSummary(user: User): UserSummary {
  return {
    id: user.id,
    name: user.name,
    handle: user.handle,
    avatar: user.avatarUrl,
    // The Somewhere badge goes with the identity it was granted to
    verified: user.verified && isIdentityVerified(user),
    identityVerified: isIdentityVerified(user),
    humanVerified: isHumanVerified(user),
    worldIdVerified: isWorldIdVerified(user),
    bio: user.bio,
  };
}

/**
 * The signed-in user's own profile: also every wallet of the account. Only
 * shown to themselves: listing them publicly would tell anyone which wallets
 * belong to the same person.
 */
export interface OwnProfile extends UserProfile {
  identityStatus: User['identityStatus'];
  role: User['role'];
  wallets: {
    family: Wallet['family'];
    address: string;
    isPrimary: boolean;
    isPublic: boolean;
  }[];
}

export function toOwnProfile(user: User & { wallets: Wallet[] }): OwnProfile {
  return {
    ...toUserProfile(user),
    identityStatus: user.identityStatus,
    role: user.role,
    wallets: [...user.wallets]
      .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
      .map(({ family, address, isPrimary, isPublic }) => ({
        family,
        address,
        isPrimary,
        isPublic,
      })),
  };
}

export function toUserProfile(user: User & { wallets: Wallet[] }): UserProfile {
  const primaryWallet =
    user.wallets.find((wallet) => wallet.isPrimary) ?? user.wallets[0];

  return {
    ...toUserSummary(user),
    banner: user.bannerUrl,
    walletAddress: primaryWallet?.address ?? null,
    joinedAt: user.createdAt.toISOString(),
    followingCount: user.followingCount,
    followersCount: user.followersCount,
  };
}
