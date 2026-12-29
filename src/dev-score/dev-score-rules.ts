/**
 * PROVISIONAL: the formula of the Dev Score is still to be decided. Only its
 * principles are set (see "Somewhere - Tier 1", 3.2): on-chain data only,
 * 0 to 100, visible reasons, and Not Rated without history. Change the
 * numbers here and nowhere else.
 */

/** A launch is judged once it is this old: before, its outcome is open. */
export const JUDGED_AFTER_MS = 24 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
export const SURVIVAL_7D_MS = 7 * DAY_MS;
export const SURVIVAL_30D_MS = 30 * DAY_MS;

/** Below this peak a pool is too small to tell a pulled liquidity apart. */
export const MIN_PEAK_LIQUIDITY_USD = 1_000;
/** Falling to this share of the peak, or less, counts as a pull or a collapse. */
export const FALL_TO_SHARE = 0.1;
/** Still trading means at least this much liquidity. */
export const ALIVE_LIQUIDITY_USD = 1_000;

/**
 * How much each part weighs in the score. Missing parts are left out.
 * Graduating is only mentioned, never weighed: many tokens start on an
 * exchange, with no curve to complete.
 */
export const WEIGHTS = {
  /** Neither rugs nor collapses. */
  clean: 0.6,
  survived7d: 0.25,
  survived30d: 0.15,
} as const;

/** A collapse without proof of a rug counts this much of one. */
export const COLLAPSE_WEIGHT = 0.5;

/** With fewer judged launches than this, the score cannot reach Trusted. */
export const MIN_LAUNCHES_FOR_TRUSTED = 3;
export const MAX_SCORE_WITH_LITTLE_HISTORY = 74;

/** The levels, from the score and the rugs. */
export const TRUSTED_FROM = 75;
export const RISK_BELOW = 40;
export const REPEAT_RUG_FROM = 2;

/**
 * How often a launch is checked again, by age: often while young, when it
 * changes most, and no more after its first month.
 */
export function nextCheckAfter(ageMs: number): number | null {
  if (ageMs < DAY_MS) return 60 * 60_000;
  if (ageMs < 8 * DAY_MS) return 12 * 60 * 60_000;
  if (ageMs < 32 * DAY_MS) return 2 * DAY_MS;
  return null;
}
