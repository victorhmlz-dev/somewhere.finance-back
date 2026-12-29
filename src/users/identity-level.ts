import type { User } from '../generated/prisma/client.js';

/** What decides how far an account proved who is behind it. */
export type IdentityFields = Pick<User, 'identityStatus' | 'worldIdNullifier'>;

/** The fields to select to decide it. */
export const IDENTITY_FIELDS = {
  identityStatus: true,
  worldIdNullifier: true,
} as const;

/**
 * Whether a document proves who the person is: Didit (document and face).
 * A restricted account loses it whatever the
 * providers say. It says nothing of reliability: the scores measure that.
 */
export function isIdentityVerified(user: IdentityFields): boolean {
  if (user.identityStatus === 'restricted') return false;
  return user.identityStatus === 'verified';
}

/**
 * Whether World ID proved the account is one unique human. Apart from the
 * identity: an account can have both, and shows both.
 */
export function isWorldIdVerified(user: IdentityFields): boolean {
  if (user.identityStatus === 'restricted') return false;
  return user.worldIdNullifier !== null;
}

/**
 * Whether the account is known to be one unique human: World ID, or a
 * verified identity, which proves it too.
 */
export function isHumanVerified(user: IdentityFields): boolean {
  if (user.identityStatus === 'restricted') return false;
  return isIdentityVerified(user) || user.worldIdNullifier !== null;
}
