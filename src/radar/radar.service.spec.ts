import type { MarketSource } from './market-source.js';
import {
  type MarketToken,
  type SafetyReport,
  UNCHECKED_SAFETY,
} from './radar-token.js';
import type { LaunchHistoryService } from '../dev-score/launch-history.service.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { RugReportsService } from '../rug-reports/rug-reports.service.js';
import { RadarService } from './radar.service.js';

const rugReports = {
  confirmedAmong: async () => new Set<string>(),
} as unknown as RugReportsService;
const recordFromRadar = vi.fn(async () => {});
const recordListed = vi.fn(async () => {});
const history = {
  scoresOf: async () => new Map(),
  historyOf: async () => ({
    devScore: { score: null, level: 'not-rated', reasons: [], stats: {} },
    launches: [],
  }),
  recordFromRadar,
  recordListed,
} as unknown as LaunchHistoryService;
const projects = {
  ownersAmong: async () => new Map(),
} as unknown as ProjectsService;
const START = Date.parse('2026-12-14T12:00:00Z');
const MINUTE_MS = 60_000;

const launch = (address: string, minutesAgo = 1, volume = 0): MarketToken => ({
  chain: 'solana',
  address,
  name: address,
  symbol: address,
  logo: null,
  launchpad: { id: 'pumpfun', name: 'pump.fun' },
  pairSymbol: 'SOL',
  launchedAt: new Date(START - minutesAgo * MINUTE_MS).toISOString(),
  priceUsd: 1,
  marketCapUsd: 1000,
  volume24hUsd: volume,
  liquidityUsd: 100,
  graduationPercent: null,
});

const report: SafetyReport = {
  holders: 12,
  creatorAddress: 'Creator',
  creatorLaunches: [
    { address: 'A', launchedAt: '2026-12-14T11:59:00Z', marketCapUsd: 1 },
    { address: 'Old', launchedAt: '2026-12-01T00:00:00Z', marketCapUsd: 2 },
  ],
  safety: { ...UNCHECKED_SAFETY, top10Percent: 20, isCreatorReported: true },
};

describe('RadarService', () => {
  let solana: MarketToken[];
  let market: MarketSource;
  const newTokens = vi.fn();
  const refresh = vi.fn();
  const checkSafety = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers({ now: START, toFake: ['Date'] });
    vi.clearAllMocks();
    solana = [launch('A')];
    newTokens.mockImplementation(async (chain: string) =>
      chain === 'solana' ? solana : [],
    );
    refresh.mockResolvedValue(new Map());
    checkSafety.mockResolvedValue(report);
    market = { newTokens, refresh };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows a new token as unchecked until its check arrives', async () => {
    let answer: (value: SafetyReport) => void = () => {};
    checkSafety.mockReturnValue(
      new Promise<SafetyReport>((resolve) => {
        answer = resolve;
      }),
    );
    const radar = new RadarService(
      market,
      checkSafety,
      rugReports,
      history,
      projects,
    );
    const [first] = (await radar.list()).items;
    expect(first).toMatchObject({ id: 'solana:A', checkedAt: null });
    expect(first.safety).toEqual({
      ...UNCHECKED_SAFETY,
      isConfirmedRug: false,
    });

    answer(report);
    await radar.whenChecked();
    const [checked] = (await radar.list()).items;
    expect(checked).toMatchObject({ holders: 12, creatorAddress: 'Creator' });
    expect(checked.safety.top10Percent).toBe(20);
  });

  it('reads the market once for everyone who looks at the same time', async () => {
    const radar = new RadarService(
      market,
      checkSafety,
      rugReports,
      history,
      projects,
    );
    await Promise.all([radar.list(), radar.list(), radar.list()]);
    await radar.list();
    expect(newTokens).toHaveBeenCalledTimes(4); // once per network
  });

  it('keeps the other networks when one does not answer', async () => {
    newTokens.mockImplementation(async (chain: string) => {
      if (chain === 'bsc') throw new Error('429');
      return chain === 'solana' ? solana : [];
    });
    const radar = new RadarService(
      market,
      checkSafety,
      rugReports,
      history,
      projects,
    );
    const { items, unavailable } = await radar.list();
    expect(items).toHaveLength(1);
    expect(unavailable).toEqual(['bsc']);
  });

  it('keeps the newest and, of the rest, the most traded', async () => {
    solana = Array.from({ length: 40 }, (_, index) =>
      launch(`T${index}`, index + 1, index),
    );
    const { items } = await new RadarService(
      market,
      checkSafety,
      rugReports,
      history,
      projects,
    ).list();
    const kept = items.map((token) => token.symbol);
    expect(kept).toHaveLength(30);
    expect(kept).toEqual(expect.arrayContaining(['T0', 'T14', 'T25', 'T39']));
    expect(kept).not.toContain('T24');
  });

  it('keeps what was checked when the market is read again', async () => {
    const radar = new RadarService(
      market,
      checkSafety,
      rugReports,
      history,
      projects,
    );
    await radar.list();
    await radar.whenChecked();
    solana = [launch('B', 0)];
    vi.setSystemTime(START + 6 * MINUTE_MS);

    const { items } = await radar.list();
    expect(items.map((token) => token.symbol)).toEqual(['B', 'A']);
    expect(items[1].safety.top10Percent).toBe(20);
  });

  it('reads one network per turn while someone looks', async () => {
    const radar = new RadarService(
      market,
      checkSafety,
      rugReports,
      history,
      projects,
    );
    await radar.list();
    refresh.mockResolvedValue(new Map([['A', { priceUsd: 7 }]]));
    newTokens.mockClear();

    for (let turn = 1; turn <= 2; turn += 1) {
      vi.setSystemTime(START + turn * 30_000);
      await radar.list();
      await radar.whenRead();
    }
    expect(newTokens.mock.calls.flat()).toEqual(['ethereum', 'solana']);
    expect((await radar.list()).items[0].priceUsd).toBe(7);
  });

  it('leaves a token unchecked when the check fails', async () => {
    checkSafety.mockRejectedValue(new Error('down'));
    const radar = new RadarService(
      market,
      checkSafety,
      rugReports,
      history,
      projects,
    );
    await radar.list();
    await radar.whenChecked();
    expect((await radar.list()).items[0].checkedAt).toBeNull();
  });

  it('lists the launches of a creator once each', async () => {
    const radar = new RadarService(
      market,
      checkSafety,
      rugReports,
      history,
      projects,
    );
    await radar.list();
    await radar.whenChecked();
    const creator = await radar.creator('Creator');
    expect(creator?.isReported).toBe(true);
    expect(creator?.launches.map((item) => item.address)).toEqual(['A', 'Old']);
    // Solana is case-sensitive
    expect(await radar.creator('creator')).toBeNull();
  });

  it('keeps every checked launch, and the earlier ones listed, in the history', async () => {
    const radar = new RadarService(
      market,
      checkSafety,
      rugReports,
      history,
      projects,
    );
    await radar.list();
    await radar.whenChecked();
    expect(recordFromRadar).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'solana:A', creatorAddress: 'Creator' }),
    );
    expect(recordListed).toHaveBeenCalledWith('solana', 'Creator', [
      expect.objectContaining({ address: 'Old' }),
    ]);
  });
});
