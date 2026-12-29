/** The networks the Radar watches, by the key the front uses for each. */
export const RADAR_CHAINS = ['ethereum', 'solana', 'bsc', 'robinhood'] as const;
export type RadarChain = (typeof RADAR_CHAINS)[number];

/** What the market says about a token. Null where it says nothing. */
export interface MarketToken {
  chain: RadarChain;
  address: string;
  name: string;
  symbol: string;
  logo: string | null;
  /** Where it was launched: a launchpad, or the exchange of its first pool. */
  launchpad: { id: string; name: string };
  pairSymbol: string;
  launchedAt: string;
  priceUsd: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  liquidityUsd: number | null;
  /** Progress of its bonding curve; 100 once graduated, null without curve. */
  graduationPercent: number | null;
}

/**
 * What can be checked about a token on chain. Null always means "not
 * checked", never "nothing wrong".
 */
export interface Safety {
  bundledPercent: number | null;
  sniperPercent: number | null;
  exemptWallets: number | null;
  buyTaxPercent: number | null;
  sellTaxPercent: number | null;
  unlockedLiquidityPercent: number | null;
  top10Percent: number | null;
  clusteredPercent: number | null;
  /** Whether holders cannot sell it. */
  isSellBlocked: boolean | null;
  /** Whether someone can still mint, pause, freeze or change its taxes. */
  hasOwnerControl: boolean | null;
  /** Whether the source reports its creator for earlier scams. */
  isCreatorReported: boolean | null;
  /** Other tokens launched by the same creator. */
  otherLaunches: number | null;
  /** Whether Somewhere's moderators confirmed a community rug report. */
  isConfirmedRug: boolean | null;
}

export interface CreatorLaunch {
  address: string;
  launchedAt: string;
  marketCapUsd: number | null;
}

export interface SafetyReport {
  safety: Safety;
  holders: number | null;
  creatorAddress: string | null;
  /** Every launch known of the creator, when the source lists them. */
  creatorLaunches: CreatorLaunch[];
}

/** A token as the API answers it. */
export interface RadarToken extends MarketToken {
  id: string;
  holders: number | null;
  creatorAddress: string | null;
  safety: Safety;
  /** When its safety was last checked. Null while it waits its turn. */
  checkedAt: string | null;
}

export const UNCHECKED_SAFETY: Safety = {
  bundledPercent: null,
  sniperPercent: null,
  exemptWallets: null,
  buyTaxPercent: null,
  sellTaxPercent: null,
  unlockedLiquidityPercent: null,
  top10Percent: null,
  clusteredPercent: null,
  isSellBlocked: null,
  hasOwnerControl: null,
  isCreatorReported: null,
  otherLaunches: null,
  isConfirmedRug: null,
};

/** EVM addresses are the same in any case; Solana's are not. */
export const radarTokenId = (chain: RadarChain, address: string) =>
  `${chain}:${chain === 'solana' ? address : address.toLowerCase()}`;

/** A number from an outside source, or null for anything else. */
export function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Asks a source one request at a time, with a gap between them. */
export function pacedRequests(gapMs: number) {
  let last: Promise<unknown> = Promise.resolve();
  return (url: string): Promise<unknown> => {
    const answer = last.then(() => fetchJson(url));
    last = answer
      .catch(() => undefined)
      .then(() => new Promise((resolve) => setTimeout(resolve, gapMs)));
    return answer;
  };
}

/** A token's address as stored: EVM in lowercase, Solana as it is. */
export const normalizeTokenAddress = (chain: string, address: string) =>
  chain === 'solana' ? address : address.toLowerCase();

/** Asks an outside source, with a limit on how long it can take. */
export async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    throw new Error(`${new URL(url).hostname} answered ${response.status}`);
  }
  return response.json();
}
