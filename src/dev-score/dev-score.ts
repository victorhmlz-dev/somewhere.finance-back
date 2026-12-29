import {
  ALIVE_LIQUIDITY_USD,
  COLLAPSE_WEIGHT,
  FALL_TO_SHARE,
  JUDGED_AFTER_MS,
  MAX_SCORE_WITH_LITTLE_HISTORY,
  MIN_LAUNCHES_FOR_TRUSTED,
  MIN_PEAK_LIQUIDITY_USD,
  REPEAT_RUG_FROM,
  RISK_BELOW,
  SURVIVAL_30D_MS,
  SURVIVAL_7D_MS,
  TRUSTED_FROM,
  WEIGHTS,
} from './dev-score-rules.js';

/** What is known of a launch, as kept in `token_launches`. */
export interface LaunchRecord {
  chain: string;
  tokenAddress: string;
  launchedAt: Date;
  observedFromLaunch: boolean;
  peakLiquidityUsd: number | null;
  peakPriceUsd: number | null;
  liquidityUsd: number | null;
  priceUsd: number | null;
  graduated: boolean;
  liquidityPulledAt: Date | null;
  collapsedAt: Date | null;
  survived7d: boolean | null;
  survived30d: boolean | null;
}

/** Today's numbers of a launch. Null where the market says nothing. */
export interface LaunchMarket {
  liquidityUsd: number | null;
  priceUsd: number | null;
  graduationPercent: number | null;
}

/**
 * A launch after a new look at its market: its peaks, whether its liquidity
 * was pulled or it collapsed, and whether it survived 7 and 30 days. What
 * happened once stays: a launch that was pulled is never unpulled.
 */
export function followLaunch(
  launch: LaunchRecord,
  market: LaunchMarket,
  now: Date,
): LaunchRecord {
  const ageMs = now.getTime() - launch.launchedAt.getTime();
  const max = (a: number | null, b: number | null) =>
    a === null ? b : b === null ? a : Math.max(a, b);
  const peakLiquidityUsd = launch.observedFromLaunch
    ? max(launch.peakLiquidityUsd, market.liquidityUsd)
    : launch.peakLiquidityUsd;
  const peakPriceUsd = launch.observedFromLaunch
    ? max(launch.peakPriceUsd, market.priceUsd)
    : launch.peakPriceUsd;

  const liquidity = market.liquidityUsd;
  const isPulled =
    peakLiquidityUsd !== null &&
    peakLiquidityUsd >= MIN_PEAK_LIQUIDITY_USD &&
    liquidity !== null &&
    liquidity <= peakLiquidityUsd * FALL_TO_SHARE;
  const isCollapsed =
    ageMs <= JUDGED_AFTER_MS &&
    peakPriceUsd !== null &&
    market.priceUsd !== null &&
    market.priceUsd <= peakPriceUsd * FALL_TO_SHARE;

  const liquidityPulledAt = launch.liquidityPulledAt ?? (isPulled ? now : null);
  const isAlive =
    liquidityPulledAt === null &&
    liquidity !== null &&
    liquidity >= ALIVE_LIQUIDITY_USD;
  // Decided once, at the first look after the mark
  const survivedAt = (current: boolean | null, markMs: number) =>
    current ?? (ageMs >= markMs ? isAlive : null);

  return {
    ...launch,
    peakLiquidityUsd,
    peakPriceUsd,
    liquidityUsd: liquidity ?? launch.liquidityUsd,
    priceUsd: market.priceUsd ?? launch.priceUsd,
    graduated: launch.graduated || market.graduationPercent === 100,
    liquidityPulledAt,
    collapsedAt: launch.collapsedAt ?? (isCollapsed ? now : null),
    survived7d: survivedAt(launch.survived7d, SURVIVAL_7D_MS),
    survived30d: survivedAt(launch.survived30d, SURVIVAL_30D_MS),
  };
}

export type DevScoreLevel = 'trusted' | 'neutral' | 'risk' | 'repeat-rug';

/**
 * Why the score is what it is. `text` is in English with {placeholders},
 * filled from `values`: the front translates it.
 */
export interface DevScoreReason {
  impact: 'positive' | 'negative' | 'neutral';
  text: string;
  values?: Record<string, number>;
}

export interface DevScoreStats {
  launches: number;
  judged: number;
  rugs: number;
  collapses: number;
  /** Shares from 0 to 100, null when no launch is old enough. */
  survived7dPercent: number | null;
  survived30dPercent: number | null;
  graduatedPercent: number | null;
}

export interface DevScore {
  /** 0 to 100; null is Not Rated. */
  score: number | null;
  level: DevScoreLevel | 'not-rated';
  reasons: DevScoreReason[];
  stats: DevScoreStats;
}

const percent = (part: number, whole: number) =>
  whole === 0 ? null : Math.round((100 * part) / whole);

/**
 * The Dev Score of one or more creator wallets, from their launches.
 * `confirmedRugs` holds the "<chain>:<address>" of the launches that
 * Somewhere's moderators confirmed as rugs.
 */
export function devScoreOf(
  launches: LaunchRecord[],
  confirmedRugs: Set<string>,
  now: Date,
): DevScore {
  const ageOf = (launch: LaunchRecord) =>
    now.getTime() - launch.launchedAt.getTime();
  const judged = launches.filter((launch) => ageOf(launch) >= JUDGED_AFTER_MS);
  const isRug = (launch: LaunchRecord) =>
    launch.liquidityPulledAt !== null ||
    confirmedRugs.has(`${launch.chain}:${launch.tokenAddress}`);
  // A young launch already pulled or confirmed is a rug too
  const rugs = launches.filter(isRug).length;
  const collapses = judged.filter(
    (launch) => !isRug(launch) && launch.collapsedAt !== null,
  ).length;
  const seven = judged.filter((launch) => launch.survived7d !== null);
  const thirty = judged.filter((launch) => launch.survived30d !== null);
  const stats: DevScoreStats = {
    launches: launches.length,
    judged: judged.length,
    rugs,
    collapses,
    survived7dPercent: percent(
      seven.filter((launch) => launch.survived7d).length,
      seven.length,
    ),
    survived30dPercent: percent(
      thirty.filter((launch) => launch.survived30d).length,
      thirty.length,
    ),
    graduatedPercent: percent(
      judged.filter((launch) => launch.graduated).length,
      judged.length,
    ),
  };

  if (judged.length === 0 && rugs === 0) {
    return {
      score: null,
      level: 'not-rated',
      stats,
      reasons: [
        launches.length === 0
          ? {
              impact: 'neutral',
              text: 'No token launches by this creator have been seen yet.',
            }
          : {
              impact: 'neutral',
              text: 'Its launches are less than a day old: too soon to judge them.',
            },
      ],
    };
  }

  const total = Math.max(judged.length, rugs);
  const parts: [number, number][] = [
    [
      WEIGHTS.clean,
      Math.max(0, 1 - (rugs + COLLAPSE_WEIGHT * collapses) / total),
    ],
  ];
  if (stats.survived7dPercent !== null)
    parts.push([WEIGHTS.survived7d, stats.survived7dPercent / 100]);
  if (stats.survived30dPercent !== null)
    parts.push([WEIGHTS.survived30d, stats.survived30dPercent / 100]);
  const weightSum = parts.reduce((sum, [weight]) => sum + weight, 0);
  let score = Math.round(
    (100 * parts.reduce((sum, [weight, value]) => sum + weight * value, 0)) /
      weightSum,
  );
  const littleHistory = judged.length < MIN_LAUNCHES_FOR_TRUSTED;
  if (littleHistory) score = Math.min(score, MAX_SCORE_WITH_LITTLE_HISTORY);
  // A rug always means Risk: the number says the same as the level
  if (rugs > 0) score = Math.min(score, RISK_BELOW - 1);

  const level: DevScoreLevel =
    rugs >= REPEAT_RUG_FROM
      ? 'repeat-rug'
      : rugs > 0 || score < RISK_BELOW
        ? 'risk'
        : score >= TRUSTED_FROM
          ? 'trusted'
          : 'neutral';

  const reasons: DevScoreReason[] = [];
  if (rugs > 0) {
    reasons.push({
      impact: 'negative',
      text: '{rugs} of its {launches} launches ended in a rug: liquidity pulled or confirmed by moderators.',
      values: { rugs, launches: total },
    });
  } else {
    reasons.push({
      impact: 'positive',
      text: 'None of its {launches} judged launches had its liquidity pulled.',
      values: { launches: judged.length },
    });
  }
  if (collapses > 0) {
    reasons.push({
      impact: 'negative',
      text: '{collapses} fell more than 90% in their first day.',
      values: { collapses },
    });
  }
  if (stats.survived7dPercent !== null) {
    reasons.push({
      impact: stats.survived7dPercent >= 50 ? 'positive' : 'neutral',
      text: '{percent}% were still trading after 7 days.',
      values: { percent: stats.survived7dPercent },
    });
  }
  if (stats.survived30dPercent !== null) {
    reasons.push({
      impact: stats.survived30dPercent >= 50 ? 'positive' : 'neutral',
      text: '{percent}% were still trading after 30 days.',
      values: { percent: stats.survived30dPercent },
    });
  }
  if (stats.graduatedPercent) {
    reasons.push({
      impact: 'positive',
      text: '{percent}% completed their bonding curve.',
      values: { percent: stats.graduatedPercent },
    });
  }
  if (littleHistory) {
    reasons.push({
      impact: 'neutral',
      text: 'Little history yet: with fewer than {minimum} judged launches the score stays below Trusted.',
      values: { minimum: MIN_LAUNCHES_FOR_TRUSTED },
    });
  }
  return { score, level, reasons, stats };
}
