import type { PointsAction } from '../generated/prisma/enums.js';

/**
 * PROVISIONAL: the values of Somewhere Points are still to be decided. Only
 * how they compare is set: a confirmed rug report is worth the most, daily
 * use and a complete profile the least. Change them here and nowhere else.
 */
export const POINTS_FOR: Record<PointsAction, number> = {
  rug_report_confirmed: 500,
  profile_completed: 50,
  daily_visit: 5,
  false_rug_report: -250,
};

/** What a verified identity multiplies the Points earned by. Never losses. */
export const VERIFIED_MULTIPLIER = 1.5;

/**
 * Seasons last two to three months. The first one starts when Points open;
 * add the start of each next one here.
 */
export const SEASON_STARTS = [new Date('2026-12-01T00:00:00Z')];

/** The season a moment belongs to: 1 for the first. */
export function seasonAt(moment: Date): number {
  const started = SEASON_STARTS.filter((start) => start <= moment).length;
  return Math.max(started, 1);
}

export function pointsFor(action: PointsAction, isVerified: boolean): number {
  const points = POINTS_FOR[action];
  return points > 0 && isVerified
    ? Math.round(points * VERIFIED_MULTIPLIER)
    : points;
}
