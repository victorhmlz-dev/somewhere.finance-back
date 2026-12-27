import { Nullifier, signRequest } from '@worldcoin/idkit-server';
import { keccak256, toBytes, toHex } from 'viem';

const VERIFY_API = 'https://developer.world.org/api/v4/verify';

/**
 * World ID proves the person is a unique human, without saying who: the
 * "human verified" badge, below a verified identity. Its nullifier is the
 * same for the same human in this app and action, and nothing else.
 */
export interface WorldIdConfig {
  appId: `app_${string}`;
  rpId: string;
  /** Signs each request, so proofs are only asked in Somewhere's name. */
  signingKey: string;
  action: string;
  environment: 'production' | 'staging';
}

/** What the front needs to open World ID for one user. */
export interface WorldIdRequest {
  appId: string;
  action: string;
  environment: 'production' | 'staging';
  /** Binds the proof to the account: a proof for another one fails. */
  signal: string;
  rpContext: {
    rp_id: string;
    nonce: string;
    created_at: number;
    expires_at: number;
    signature: string;
  };
}

export function worldIdRequest(
  config: WorldIdConfig,
  userId: string,
): WorldIdRequest {
  const { sig, nonce, createdAt, expiresAt } = signRequest({
    signingKeyHex: config.signingKey,
    action: config.action,
  });
  return {
    appId: config.appId,
    action: config.action,
    environment: config.environment,
    signal: userId,
    rpContext: {
      rp_id: config.rpId,
      nonce,
      created_at: createdAt,
      expires_at: expiresAt,
      signature: sig,
    },
  };
}

/** World ID's hash of a signal: keccak256, shifted into the field. */
export const hashSignal = (signal: string) =>
  toHex(BigInt(keccak256(toBytes(signal))) >> 8n, { size: 32 });

/**
 * Checks a proof with World's API. Returns the human's nullifier, or null
 * when World does not accept it. Tests replace it with a fake.
 */
export type VerifyWorldIdProof = (
  config: WorldIdConfig,
  result: Record<string, unknown>,
) => Promise<string | null>;

/** Token under which it is provided, so tests can swap it. */
export const VERIFY_WORLD_ID_PROOF = Symbol('VERIFY_WORLD_ID_PROOF');

export const verifyWorldIdProof: VerifyWorldIdProof = async (
  { rpId },
  result,
) => {
  // Sent as IDKit gave it: World asks for no remapping
  const response = await fetch(`${VERIFY_API}/${encodeURIComponent(rpId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(result),
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status >= 500) {
    throw new Error(`World ID answered ${response.status}`);
  }
  const body = (await response.json().catch(() => null)) as {
    success?: boolean;
    nullifier?: string;
    results?: { success?: boolean; nullifier?: string }[];
  } | null;
  if (!response.ok || body?.success !== true) return null;
  const nullifier =
    body.nullifier ??
    body.results?.find((item) => item.success)?.nullifier ??
    null;
  return nullifier ? canonicalNullifier(nullifier) : null;
};

/**
 * One spelling per nullifier, whichever World sends: its canonical `nil_`
 * form, hex with 0x, or decimal (as World ID 4.0 responses carry it).
 */
export function canonicalNullifier(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('nil_')) {
    return Nullifier.fromCanonicalString(trimmed).toCanonicalString();
  }
  const hex = /^\d+$/.test(trimmed)
    ? BigInt(trimmed).toString(16)
    : trimmed.replace(/^0x/i, '');
  return Nullifier.fromHex(hex).toCanonicalString();
}

/**
 * Whether the proof IDKit returned asks for this account: every response
 * must carry the account's signal, for the configured action.
 */
export function isForAccount(
  config: WorldIdConfig,
  result: Record<string, unknown>,
  userId: string,
): boolean {
  // Only World ID 4.0: a legacy proof could give the same human another
  // nullifier, and with it a second account
  if (result.protocol_version !== '4.0') return false;
  if (result.action !== config.action) return false;
  if (
    result.environment !== undefined &&
    result.environment !== config.environment
  ) {
    return false;
  }
  const responses = result.responses;
  if (!Array.isArray(responses) || responses.length === 0) return false;
  const expected = hashSignal(userId);
  return responses.every(
    (item) =>
      !!item &&
      typeof item === 'object' &&
      typeof (item as { signal_hash?: unknown }).signal_hash === 'string' &&
      (item as { signal_hash: string }).signal_hash.toLowerCase() === expected,
  );
}
