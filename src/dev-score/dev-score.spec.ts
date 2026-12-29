import { devScoreOf, followLaunch, type LaunchRecord } from './dev-score.js';

const NOW = new Date('2026-12-21T12:00:00Z');
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

const launch = (
  address: string,
  ageMs: number,
  changes: Partial<LaunchRecord> = {},
): LaunchRecord => ({
  chain: 'solana',
  tokenAddress: address,
  launchedAt: new Date(NOW.getTime() - ageMs),
  observedFromLaunch: true,
  peakLiquidityUsd: null,
  peakPriceUsd: null,
  liquidityUsd: null,
  priceUsd: null,
  graduated: false,
  liquidityPulledAt: null,
  collapsedAt: null,
  survived7d: null,
  survived30d: null,
  ...changes,
});

const market = (liquidityUsd: number | null, priceUsd: number | null = 1) => ({
  liquidityUsd,
  priceUsd,
  graduationPercent: null,
});

describe('followLaunch', () => {
  it('keeps the peaks of a launch seen from the start', () => {
    const first = followLaunch(launch('A', HOUR_MS), market(5_000, 2), NOW);
    const next = followLaunch(first, market(3_000, 1), NOW);
    expect(next.peakLiquidityUsd).toBe(5_000);
    expect(next.peakPriceUsd).toBe(2);
    expect(next.liquidityUsd).toBe(3_000);
  });

  it('marks a pulled liquidity once, and keeps it', () => {
    const seen = launch('A', 2 * HOUR_MS, { peakLiquidityUsd: 20_000 });
    const pulled = followLaunch(seen, market(500), NOW);
    expect(pulled.liquidityPulledAt).toEqual(NOW);
    const later = followLaunch(
      pulled,
      market(30_000),
      new Date(NOW.getTime() + HOUR_MS),
    );
    expect(later.liquidityPulledAt).toEqual(NOW);
  });

  it('does not call a tiny pool pulled', () => {
    const tiny = launch('A', 2 * HOUR_MS, { peakLiquidityUsd: 300 });
    expect(followLaunch(tiny, market(10), NOW).liquidityPulledAt).toBeNull();
  });

  it('marks a collapse only in the first day', () => {
    const young = launch('A', 3 * HOUR_MS, { peakPriceUsd: 10 });
    expect(followLaunch(young, market(5_000, 0.5), NOW).collapsedAt).toEqual(
      NOW,
    );
    const old = launch('B', 3 * DAY_MS, { peakPriceUsd: 10 });
    expect(followLaunch(old, market(5_000, 0.5), NOW).collapsedAt).toBeNull();
  });

  it('decides survival at the first look after 7 and 30 days', () => {
    expect(
      followLaunch(launch('A', 6 * DAY_MS), market(9_000), NOW).survived7d,
    ).toBeNull();
    const week = followLaunch(launch('A', 8 * DAY_MS), market(9_000), NOW);
    expect(week).toMatchObject({ survived7d: true, survived30d: null });
    const dead = followLaunch(launch('B', 31 * DAY_MS), market(50), NOW);
    expect(dead).toMatchObject({ survived7d: false, survived30d: false });
  });

  it('never measures a fall of a launch it did not see from the start', () => {
    const listed = launch('A', 10 * DAY_MS, { observedFromLaunch: false });
    const seen = followLaunch(listed, market(5_000, 3), NOW);
    expect(seen.peakLiquidityUsd).toBeNull();
    expect(followLaunch(seen, market(0, 0), NOW).liquidityPulledAt).toBeNull();
  });

  it('remembers a graduation', () => {
    const graduated = followLaunch(
      launch('A', HOUR_MS),
      { liquidityUsd: 1, priceUsd: 1, graduationPercent: 100 },
      NOW,
    );
    expect(followLaunch(graduated, market(1), NOW).graduated).toBe(true);
  });
});

describe('devScoreOf', () => {
  it('is Not Rated without launches, or with only very young ones', () => {
    expect(devScoreOf([], new Set(), NOW)).toMatchObject({
      score: null,
      level: 'not-rated',
    });
    const young = devScoreOf([launch('A', HOUR_MS)], new Set(), NOW);
    expect(young).toMatchObject({ score: null, level: 'not-rated' });
    expect(young.reasons[0].text).toMatch(/less than a day/);
  });

  it('rates clean launches that kept trading as Trusted', () => {
    const launches = ['A', 'B', 'C'].map((address) =>
      launch(address, 40 * DAY_MS, {
        survived7d: true,
        survived30d: true,
        graduated: true,
      }),
    );
    expect(devScoreOf(launches, new Set(), NOW)).toMatchObject({
      score: 100,
      level: 'trusted',
    });
  });

  it('keeps little history below Trusted', () => {
    const launches = [
      launch('A', 40 * DAY_MS, { survived7d: true, survived30d: true }),
    ];
    const result = devScoreOf(launches, new Set(), NOW);
    expect(result.score).toBe(74);
    expect(result.level).toBe('neutral');
  });

  it('counts pulled and confirmed rugs, even on young launches', () => {
    const launches = [
      launch('A', 3 * DAY_MS, { liquidityPulledAt: NOW }),
      launch('B', HOUR_MS),
      launch('C', 3 * DAY_MS),
    ];
    const result = devScoreOf(launches, new Set(['solana:B']), NOW);
    expect(result.stats.rugs).toBe(2);
    expect(result.level).toBe('repeat-rug');
    expect(result.reasons[0]).toMatchObject({
      impact: 'negative',
      values: { rugs: 2 },
    });
  });

  it('weighs a collapse as half a rug and marks one rug as Risk', () => {
    const collapsed = devScoreOf(
      [launch('A', 2 * DAY_MS, { collapsedAt: NOW }), launch('B', 2 * DAY_MS)],
      new Set(),
      NOW,
    );
    expect(collapsed.score).toBe(74);
    expect(collapsed.stats.collapses).toBe(1);

    const oneRug = devScoreOf(
      [
        launch('A', 2 * DAY_MS, { liquidityPulledAt: NOW }),
        launch('B', 2 * DAY_MS),
      ],
      new Set(),
      NOW,
    );
    // Half its launches were clean, but a rug keeps the score below Neutral
    expect(oneRug).toMatchObject({ score: 39, level: 'risk' });
  });
});
