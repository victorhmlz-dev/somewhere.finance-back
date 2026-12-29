import { type ChainConfig, parseChains } from './chains.js';
import type { R2Config } from '../uploads/image-store.js';
import type { DiditConfig } from '../verification/didit.js';
import type { WorldIdConfig } from '../verification/world-id.js';

export interface Env {
  PORT: number;
  FRONT_URL: string;
  /** Address the API is reached at from outside, e.g. in links to uploads. */
  PUBLIC_API_URL: string;
  DATABASE_URL: string;
  JWT_SECRET: string;
  JWT_EXPIRES_IN_SECONDS: number;
  /** The networks Somewhere works with, of every family. Empty for none. */
  CHAINS: ChainConfig[];
  /** How often each chain is checked for new blocks. */
  INDEXER_POLL_MS: number;
  /** Folder uploaded images are kept in. */
  UPLOAD_DIR: string;
  /** Images a user can upload in 24 hours. */
  UPLOAD_DAILY_LIMIT: number;
  /**
   * The Cloudflare R2 bucket images are kept in. Null to keep them in
   * UPLOAD_DIR, served by the API (development).
   */
  R2: R2Config | null;
  /** Whether requests per IP are limited. Off only in tests. */
  RATE_LIMIT_ENABLED: boolean;
  /**
   * Whether launches are followed in the background for the Dev Score.
   * Off in tests: they never ask the real market.
   */
  LAUNCH_TRACKING_ENABLED: boolean;
  /**
   * How many proxies (load balancer, CDN) sit in front of the API. With 0
   * the address that connects is the client's; behind a proxy, the client's
   * address is read from X-Forwarded-For, skipping that many hops.
   */
  TRUST_PROXY: number;
  /**
   * The Privy app whose identity tokens sign users in (public, the same the
   * front uses). Null to sign in only with a wallet signature.
   */
  PRIVY_APP_ID: string | null;
  /**
   * Didit, which verifies identities: the API key, the workflow and the
   * secret its webhooks are signed with. Null, with any of them missing,
   * while verification is not offered.
   */
  DIDIT: DiditConfig | null;
  /** World ID, which proves a unique human. Null while it is not offered. */
  WORLD_ID: WorldIdConfig | null;
  /**
   * Etherscan, which tells the contracts a wallet deployed before Somewhere
   * existed. Null: a creator's history starts with what the Radar sees.
   */
  ETHERSCAN_API_KEY: string | null;
  /** The EVM networks the Etherscan plan reads: Ethereum alone when free. */
  ETHERSCAN_CHAINS: EtherscanChain[];
}

export const ETHERSCAN_CHAINS = ['ethereum', 'bsc', 'robinhood'] as const;
export type EtherscanChain = (typeof ETHERSCAN_CHAINS)[number];

function parseEtherscanChains(value: unknown): EtherscanChain[] {
  const names = String(value ?? 'ethereum')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  for (const name of names) {
    if (!(ETHERSCAN_CHAINS as readonly string[]).includes(name)) {
      throw new Error(
        `ETHERSCAN_CHAINS: ${name} is not one of ${ETHERSCAN_CHAINS.join(', ')}`,
      );
    }
  }
  return [...new Set(names)] as EtherscanChain[];
}

const text = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

function parseDidit(raw: Record<string, unknown>): DiditConfig | null {
  const apiKey = text(raw.DIDIT_API_KEY);
  const workflowId = text(raw.DIDIT_WORKFLOW_ID);
  const webhookSecret = text(raw.DIDIT_WEBHOOK_SECRET);
  const given = [apiKey, workflowId, webhookSecret].filter(Boolean).length;
  if (given === 0) return null;
  if (!apiKey || !workflowId || !webhookSecret) {
    throw new Error(
      'Set all of DIDIT_API_KEY, DIDIT_WORKFLOW_ID and DIDIT_WEBHOOK_SECRET, or none',
    );
  }
  return { apiKey, workflowId, webhookSecret };
}

function parseWorldId(raw: Record<string, unknown>): WorldIdConfig | null {
  const appId = text(raw.WORLD_ID_APP_ID);
  const rpId = text(raw.WORLD_ID_RP_ID);
  const signingKey = text(raw.WORLD_ID_SIGNING_KEY);
  const given = [appId, rpId, signingKey].filter(Boolean).length;
  if (given === 0) return null;
  if (!appId || !rpId || !signingKey) {
    throw new Error(
      'Set all of WORLD_ID_APP_ID, WORLD_ID_RP_ID and WORLD_ID_SIGNING_KEY, or none',
    );
  }
  if (!appId.startsWith('app_') || !rpId.startsWith('rp_')) {
    throw new Error(
      'WORLD_ID_APP_ID starts with app_ and WORLD_ID_RP_ID with rp_',
    );
  }
  const environment = text(raw.WORLD_ID_ENVIRONMENT) ?? 'production';
  if (environment !== 'production' && environment !== 'staging') {
    throw new Error('WORLD_ID_ENVIRONMENT must be production or staging');
  }
  return {
    appId: appId as `app_${string}`,
    rpId,
    signingKey,
    action: text(raw.WORLD_ID_ACTION) ?? 'verify-human',
    environment,
  };
}

function parseR2(raw: Record<string, unknown>): R2Config | null {
  const accountId = text(raw.R2_ACCOUNT_ID);
  const accessKeyId = text(raw.R2_ACCESS_KEY_ID);
  const secretAccessKey = text(raw.R2_SECRET_ACCESS_KEY);
  const bucket = text(raw.R2_BUCKET);
  const publicUrl = text(raw.R2_PUBLIC_URL);
  const values = [accountId, accessKeyId, secretAccessKey, bucket, publicUrl];
  const given = values.filter(Boolean).length;
  if (given === 0) return null;
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket || !publicUrl) {
    throw new Error(
      'Set all of R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET and R2_PUBLIC_URL, or none',
    );
  }
  if (!/^[0-9a-f]{32}$/.test(accountId)) {
    throw new Error('R2_ACCOUNT_ID must be the 32-character account id');
  }
  let url: URL;
  try {
    url = new URL(publicUrl);
  } catch {
    throw new Error('R2_PUBLIC_URL must be a URL');
  }
  if (url.protocol !== 'https:' || url.search || url.hash) {
    throw new Error('R2_PUBLIC_URL must be an https address, with no query');
  }
  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    publicUrl: publicUrl.replace(/\/+$/, ''),
  };
}

const ONE_WEEK_IN_SECONDS = 60 * 60 * 24 * 7;

// Runs once at startup, so a missing or malformed variable stops the app
// before it accepts any request.
export function validateEnv(raw: Record<string, unknown>): Env {
  const port = Number(raw.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `PORT must be a valid port number, got "${String(raw.PORT)}"`,
    );
  }

  const databaseUrl = raw.DATABASE_URL;
  if (typeof databaseUrl !== 'string' || !databaseUrl.startsWith('postgres')) {
    throw new Error('DATABASE_URL must be a PostgreSQL connection string');
  }

  const frontUrl = raw.FRONT_URL ?? 'http://localhost:3000';
  if (typeof frontUrl !== 'string' || !URL.canParse(frontUrl)) {
    throw new Error('FRONT_URL must be a valid URL');
  }

  const publicApiUrl = String(
    raw.PUBLIC_API_URL ?? `http://localhost:${port}/api`,
  ).replace(/\/+$/, '');
  if (!URL.canParse(publicApiUrl)) {
    throw new Error('PUBLIC_API_URL must be a valid URL');
  }

  const uploadDir = raw.UPLOAD_DIR ?? 'uploads';
  if (typeof uploadDir !== 'string' || uploadDir.trim() === '') {
    throw new Error('UPLOAD_DIR must be a folder');
  }

  const uploadDailyLimit = Number(raw.UPLOAD_DAILY_LIMIT ?? 30);
  if (!Number.isInteger(uploadDailyLimit) || uploadDailyLimit < 1) {
    throw new Error('UPLOAD_DAILY_LIMIT must be an integer of at least 1');
  }

  const rateLimit = String(raw.RATE_LIMIT_ENABLED ?? 'true');
  if (rateLimit !== 'true' && rateLimit !== 'false') {
    throw new Error('RATE_LIMIT_ENABLED must be true or false');
  }

  const launchTracking = String(raw.LAUNCH_TRACKING_ENABLED ?? 'true');
  if (launchTracking !== 'true' && launchTracking !== 'false') {
    throw new Error('LAUNCH_TRACKING_ENABLED must be true or false');
  }

  const trustProxy = Number(raw.TRUST_PROXY ?? 0);
  if (!Number.isInteger(trustProxy) || trustProxy < 0) {
    throw new Error('TRUST_PROXY must be the number of proxies, 0 or more');
  }

  const jwtSecret = raw.JWT_SECRET;
  if (typeof jwtSecret !== 'string' || jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters long');
  }

  const jwtExpiresIn = Number(
    raw.JWT_EXPIRES_IN_SECONDS ?? ONE_WEEK_IN_SECONDS,
  );
  if (!Number.isInteger(jwtExpiresIn) || jwtExpiresIn < 60) {
    throw new Error('JWT_EXPIRES_IN_SECONDS must be an integer of at least 60');
  }

  const indexerPollMs = Number(raw.INDEXER_POLL_MS ?? 4000);
  if (!Number.isInteger(indexerPollMs) || indexerPollMs < 250) {
    throw new Error('INDEXER_POLL_MS must be an integer of at least 250');
  }

  return {
    PORT: port,
    FRONT_URL: frontUrl,
    PUBLIC_API_URL: publicApiUrl,
    DATABASE_URL: databaseUrl,
    JWT_SECRET: jwtSecret,
    JWT_EXPIRES_IN_SECONDS: jwtExpiresIn,
    CHAINS: parseChains(raw.CHAINS, raw.EVM_CHAINS),
    INDEXER_POLL_MS: indexerPollMs,
    UPLOAD_DIR: uploadDir,
    UPLOAD_DAILY_LIMIT: uploadDailyLimit,
    R2: parseR2(raw),
    RATE_LIMIT_ENABLED: rateLimit === 'true',
    LAUNCH_TRACKING_ENABLED: launchTracking === 'true',
    TRUST_PROXY: trustProxy,
    PRIVY_APP_ID:
      typeof raw.PRIVY_APP_ID === 'string' && raw.PRIVY_APP_ID.trim()
        ? raw.PRIVY_APP_ID.trim()
        : null,
    DIDIT: parseDidit(raw),
    WORLD_ID: parseWorldId(raw),
    ETHERSCAN_API_KEY:
      typeof raw.ETHERSCAN_API_KEY === 'string' && raw.ETHERSCAN_API_KEY.trim()
        ? raw.ETHERSCAN_API_KEY.trim()
        : null,
    ETHERSCAN_CHAINS: parseEtherscanChains(raw.ETHERSCAN_CHAINS),
  };
}
