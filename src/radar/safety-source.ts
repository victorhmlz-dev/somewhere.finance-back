import {
  pacedRequests,
  type RadarChain,
  type SafetyReport,
  toNumber,
  UNCHECKED_SAFETY,
} from './radar-token.js';

/**
 * Checks the contract of a token and who holds it. Null when the source does
 * not know the token yet. Tests replace it with a fake.
 */
export type SafetySource = (
  chain: RadarChain,
  address: string,
) => Promise<SafetyReport | null>;

/** Token under which the source is provided, so tests can swap it. */
export const SAFETY_SOURCE = Symbol('SAFETY_SOURCE');

const GOPLUS = 'https://api.gopluslabs.io/api/v1/token_security';
const RUGCHECK = 'https://api.rugcheck.xyz/v1/tokens';
const EVM_CHAIN_IDS: Record<Exclude<RadarChain, 'solana'>, number> = {
  ethereum: 1,
  bsc: 56,
  robinhood: 4663,
};
const TOP_HOLDERS = 10;

/** Tokens sent to these are gone: nobody can sell them. */
const BURN_ADDRESSES = new Set([
  '0x0000000000000000000000000000000000000000',
  '0x000000000000000000000000000000000000dead',
]);
const isBurned = (address: string) => BURN_ADDRESSES.has(address.toLowerCase());

const sum = (values: number[]) =>
  values.reduce((total, value) => total + value, 0);
const roundPercent = (percent: number) =>
  Math.min(Math.round(percent * 100) / 100, 100);
/** 0.08 is 8%. */
const shareToPercent = (share: number | null) =>
  share === null ? null : Math.round(share * 10_000) / 100;

interface GoPlusHolder {
  address: string;
  percent: string;
  is_contract?: number;
  is_locked?: number;
}

type GoPlusToken = Record<string, unknown> & {
  holders?: GoPlusHolder[];
  lp_holders?: GoPlusHolder[];
};

const sumShares = (holders: GoPlusHolder[]) =>
  roundPercent(100 * sum(holders.map((holder) => Number(holder.percent))));

/** GoPlus says "1" or "0", and nothing when it did not check. */
const toFlag = (value: unknown) =>
  value === '1' ? true : value === '0' ? false : null;

const OWNER_POWERS = [
  'is_mintable',
  'can_take_back_ownership',
  'hidden_owner',
  'transfer_pausable',
  'slippage_modifiable',
  'owner_change_balance',
];

function hasOwnerControl(token: GoPlusToken): boolean | null {
  // Of a closed contract nothing about its powers is known
  if (token.is_open_source !== '1') return null;
  const powers = OWNER_POWERS.map((power) => toFlag(token[power]));
  if (powers.includes(true)) return true;
  return powers.includes(null) ? null : false;
}

function isSellBlocked(token: GoPlusToken): boolean | null {
  if (token.is_honeypot === '1' || token.cannot_sell_all === '1') return true;
  // Without a tax measured there was no test sale, so "no" is not known
  return toNumber(token.sell_tax) === null ? null : false;
}

export function readGoPlus(token: GoPlusToken): SafetyReport {
  // Pools, lockers and curves hold tokens for everyone: they are not people
  const people = token.holders?.filter(
    (holder) =>
      !holder.is_contract && !holder.is_locked && !isBurned(holder.address),
  );
  const unlocked = token.lp_holders?.filter(
    (holder) => !holder.is_locked && !isBurned(holder.address),
  );

  return {
    holders: toNumber(token.holder_count) || null,
    creatorAddress:
      typeof token.creator_address === 'string'
        ? token.creator_address || null
        : null,
    creatorLaunches: [],
    safety: {
      ...UNCHECKED_SAFETY,
      buyTaxPercent: shareToPercent(toNumber(token.buy_tax)),
      sellTaxPercent: shareToPercent(toNumber(token.sell_tax)),
      unlockedLiquidityPercent:
        unlocked && token.lp_holders?.length ? sumShares(unlocked) : null,
      top10Percent:
        people && token.holders?.length
          ? sumShares(people.slice(0, TOP_HOLDERS))
          : null,
      isSellBlocked: isSellBlocked(token),
      hasOwnerControl: hasOwnerControl(token),
      isCreatorReported: toFlag(token.honeypot_with_same_creator),
    },
  };
}

interface RugCheckReport {
  mint: string;
  creator?: string;
  totalHolders?: number;
  rugged?: boolean;
  mintAuthority?: string | null;
  freezeAuthority?: string | null;
  transferFee?: { pct?: number };
  topHolders?: { owner: string; pct: number; insider?: boolean }[] | null;
  knownAccounts?: Record<string, { type: string }> | null;
  graphInsidersDetected?: number;
  risks?: { name: string }[] | null;
  markets?: { lp?: { lpLockedPct?: number; lpLockedUSD?: number } }[] | null;
  creatorTokens?:
    { mint: string; marketCap?: number; createdAt: string }[] | null;
}

export function readRugCheck(report: RugCheckReport): SafetyReport {
  const accounts = report.knownAccounts ?? {};
  const isPerson = ({ owner }: { owner: string }) =>
    !['AMM', 'LOCKER'].includes(accounts[owner]?.type ?? '');
  const holders = report.topHolders ?? [];
  const sumHolders = (list: { pct: number }[]) =>
    roundPercent(sum(list.map((holder) => holder.pct)));

  const [mainMarket] = [...(report.markets ?? [])].sort(
    (a, b) => (b.lp?.lpLockedUSD ?? 0) - (a.lp?.lpLockedUSD ?? 0),
  );
  const lockedPercent = toNumber(mainMarket?.lp?.lpLockedPct);
  const taxPercent = toNumber(report.transferFee?.pct);
  const creatorLaunches = (report.creatorTokens ?? []).map((token) => ({
    address: token.mint,
    launchedAt: token.createdAt,
    marketCapUsd: toNumber(token.marketCap),
  }));

  return {
    holders: toNumber(report.totalHolders) || null,
    creatorAddress: report.creator || null,
    creatorLaunches,
    safety: {
      ...UNCHECKED_SAFETY,
      buyTaxPercent: taxPercent,
      sellTaxPercent: taxPercent,
      unlockedLiquidityPercent:
        lockedPercent === null ? null : roundPercent(100 - lockedPercent),
      top10Percent:
        holders.length > 0
          ? sumHolders(holders.filter(isPerson).slice(0, TOP_HOLDERS))
          : null,
      // Finding none on a token this young does not mean there are none
      clusteredPercent: report.graphInsidersDetected
        ? sumHolders(holders.filter((holder) => holder.insider))
        : null,
      hasOwnerControl: Boolean(report.mintAuthority || report.freezeAuthority),
      isCreatorReported:
        report.rugged === true ||
        (report.risks ?? []).some((risk) => /creator.*rug/i.test(risk.name)),
      otherLaunches: report.creatorTokens
        ? creatorLaunches.filter((launch) => launch.address !== report.mint)
            .length
        : null,
    },
  };
}

/** Time between requests: RugCheck allows 15 a minute and GoPlus, 30. */
const RUGCHECK_GAP_MS = 4_000;
const GOPLUS_GAP_MS = 2_000;

const askGoPlus = pacedRequests(GOPLUS_GAP_MS);
const askRugCheck = pacedRequests(RUGCHECK_GAP_MS);

/** GoPlus on the EVM chains and RugCheck on Solana, both public. */
export const publicSafety: SafetySource = async (chain, address) => {
  if (chain === 'solana') {
    const url = `${RUGCHECK}/${encodeURIComponent(address)}/report`;
    return readRugCheck((await askRugCheck(url)) as RugCheckReport);
  }
  const url = `${GOPLUS}/${EVM_CHAIN_IDS[chain]}?contract_addresses=${encodeURIComponent(address)}`;
  const answer = (await askGoPlus(url)) as {
    result?: Record<string, GoPlusToken> | null;
  };
  const token = answer.result?.[address.toLowerCase()];
  return token ? readGoPlus(token) : null;
};
