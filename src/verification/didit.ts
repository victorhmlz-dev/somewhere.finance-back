import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IdentityStatus } from '../generated/prisma/enums.js';

const API = 'https://verification.didit.me/v3';
/** Older webhooks are rejected, so a captured one cannot be sent again later. */
const MAX_WEBHOOK_AGE_SECONDS = 300;

export interface DiditConfig {
  apiKey: string;
  workflowId: string;
  webhookSecret: string;
}

/** Starts a verification. Tests replace it with a fake. */
export type StartSession = (
  config: DiditConfig,
  userId: string,
  returnUrl: string,
) => Promise<{ sessionId: string; url: string }>;

/** Token under which it is provided, so tests can swap it. */
export const START_SESSION = Symbol('START_SESSION');

export const startDiditSession: StartSession = async (
  { apiKey, workflowId },
  userId,
  returnUrl,
) => {
  const response = await fetch(`${API}/session/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    // vendor_data makes Didit return the unfinished session of the same user
    // instead of opening a second one
    body: JSON.stringify({
      workflow_id: workflowId,
      vendor_data: userId,
      callback: returnUrl,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Didit answered ${response.status}`);
  const body = (await response.json()) as { session_id: string; url: string };
  return { sessionId: body.session_id, url: body.url };
};

/**
 * Asks Didit how a session is going, for when its webhook cannot arrive (a
 * backend without a public address). Null if the session is not known.
 * Tests replace it with a fake.
 */
export type FetchSessionStatus = (
  config: DiditConfig,
  sessionId: string,
) => Promise<string | null>;

/** Token under which it is provided, so tests can swap it. */
export const FETCH_SESSION_STATUS = Symbol('FETCH_SESSION_STATUS');

export const fetchDiditSessionStatus: FetchSessionStatus = async (
  { apiKey },
  sessionId,
) => {
  const response = await fetch(
    `${API}/session/${encodeURIComponent(sessionId)}/decision/`,
    {
      headers: { Accept: 'application/json', 'x-api-key': apiKey },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Didit answered ${response.status}`);
  // The answer carries the person's documents and data: only the status is
  // read, and nothing of it is kept or logged
  const { status } = (await response.json()) as { status?: unknown };
  return typeof status === 'string' ? status : null;
};

/**
 * Didit's statuses, as the account shows them. Null keeps it as it is.
 * A session the user has not finished is not verified: starting again
 * takes them back to it, where they left it.
 */
export function toIdentityStatus(diditStatus: string): IdentityStatus | null {
  switch (diditStatus) {
    case 'Approved':
      return 'verified';
    case 'Declined':
      return 'rejected';
    case 'Not Started':
    case 'In Progress':
    case 'Awaiting User':
    case 'Abandoned':
    case 'Expired':
      return 'unverified';
    case 'In Review':
    case 'Resubmitted':
      return 'pending';
    default:
      return null;
  }
}

/** Didit signs the body with its keys sorted, at every depth. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/**
 * Checks the X-Signature-V2 of a webhook: an HMAC-SHA256 of the body as
 * compact JSON with sorted keys, which survives the body being parsed.
 */
export function isValidWebhook(
  body: unknown,
  signature: string | undefined,
  timestamp: string | undefined,
  secret: string,
  now = Date.now(),
): boolean {
  if (!signature || !timestamp) return false;
  const age = Math.abs(now / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > MAX_WEBHOOK_AGE_SECONDS) return false;

  const expected = createHmac('sha256', secret)
    .update(JSON.stringify(sortKeys(body)), 'utf8')
    .digest('hex');
  const given = Buffer.from(signature, 'utf8');
  const wanted = Buffer.from(expected, 'utf8');
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}
