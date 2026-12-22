import { readNewTokens, readUpdates } from './market-source.js';
import { readGoPlus, readRugCheck } from './safety-source.js';

const poolOf = (tokenId: string) => ({
  id: 'p1',
  type: 'pool',
  attributes: {
    pool_created_at: '2026-12-14T15:35:22Z',
    base_token_price_usd: '0.0000025',
    fdv_usd: '2500.5',
    market_cap_usd: null,
    volume_usd: { h24: '419.2' },
    reserve_in_usd: '9283.3',
  },
  relationships: {
    base_token: { data: { id: tokenId } },
    quote_token: { data: { id: 'weth' } },
    dex: { data: { id: 'pons-v3' } },
  },
});
const tokenOf = (id: string, coinId: string | null = null) => ({
  id,
  type: 'token',
  attributes: {
    address: `0x${id}`,
    name: id,
    symbol: id.toUpperCase(),
    image_url: 'data:image/svg+xml,unsafe',
    coingecko_coin_id: coinId,
  },
});
const dex = { id: 'pons-v3', type: 'dex', attributes: { name: 'Pons V3' } };

describe('GeckoTerminal', () => {
  it('reads a new token with its launchpad and its pair', () => {
    const [found] = readNewTokens('robinhood', {
      data: [poolOf('cat')],
      included: [tokenOf('cat'), tokenOf('weth', 'weth'), dex],
    });
    expect(found).toMatchObject({
      address: '0xcat',
      symbol: 'CAT',
      logo: null,
      launchpad: { id: 'pons', name: 'Pons' },
      pairSymbol: 'WETH',
      marketCapUsd: 2500.5,
      liquidityUsd: 9283.3,
    });
  });

  it('leaves out new pools of tokens listed before', () => {
    const found = readNewTokens('robinhood', {
      data: [poolOf('usdc')],
      included: [tokenOf('usdc', 'usd-coin'), tokenOf('weth', 'weth'), dex],
    });
    expect(found).toEqual([]);
  });

  it('updates only what it knows, with the curve from 0 to 100', () => {
    const updates = readUpdates({
      data: [
        {
          id: 't',
          type: 'token',
          attributes: {
            address: 'T',
            price_usd: '2',
            volume_usd: { h24: null },
            launchpad_details: {
              graduation_percentage: -5.2,
              completed: false,
            },
          },
        },
      ],
    });
    expect(updates.get('T')).toEqual({ priceUsd: 2, graduationPercent: 0 });
  });
});

describe('GoPlus', () => {
  it('reads taxes, holders that are people and unlocked liquidity', () => {
    const { safety, holders, creatorAddress } = readGoPlus({
      buy_tax: '0.08',
      sell_tax: '0.4939',
      is_honeypot: '0',
      is_open_source: '1',
      slippage_modifiable: '1',
      honeypot_with_same_creator: '0',
      holder_count: '32',
      creator_address: '0xc',
      holders: [
        { address: '0xa', percent: '0.5', is_contract: 0, is_locked: 0 },
        { address: '0xpool', percent: '0.3', is_contract: 1, is_locked: 0 },
      ],
      lp_holders: [
        { address: '0xa', percent: '0.4', is_locked: 0 },
        { address: '0xlock', percent: '0.6', is_locked: 1 },
      ],
    });
    expect(holders).toBe(32);
    expect(creatorAddress).toBe('0xc');
    expect(safety).toMatchObject({
      buyTaxPercent: 8,
      sellTaxPercent: 49.39,
      isSellBlocked: false,
      hasOwnerControl: true,
      isCreatorReported: false,
      top10Percent: 50,
      unlockedLiquidityPercent: 40,
      bundledPercent: null,
    });
  });

  it('says nothing about a token it has not tested yet', () => {
    const { safety, holders } = readGoPlus({
      buy_tax: '',
      sell_tax: '',
      is_honeypot: '0',
      is_open_source: '0',
      holder_count: '0',
    });
    expect(holders).toBeNull();
    expect(Object.values(safety).every((value) => value === null)).toBe(true);
  });
});

describe('RugCheck', () => {
  it('reads the holders, the creator and its other launches', () => {
    const { safety, creatorLaunches } = readRugCheck({
      mint: 'A',
      creator: 'C',
      mintAuthority: null,
      freezeAuthority: null,
      transferFee: { pct: 0 },
      topHolders: [
        { owner: 'Pool', pct: 80 },
        { owner: 'X', pct: 5.5 },
      ],
      knownAccounts: { Pool: { type: 'AMM' } },
      graphInsidersDetected: 0,
      risks: [{ name: 'Creator history of rugged tokens' }],
      markets: [{ lp: { lpLockedPct: 100, lpLockedUSD: 10 } }],
      creatorTokens: [
        { mint: 'A', createdAt: '2026-12-14T15:35:33Z' },
        { mint: 'B', createdAt: '2026-12-13T15:35:33Z', marketCap: 5 },
      ],
    });
    expect(creatorLaunches).toHaveLength(2);
    expect(safety).toMatchObject({
      top10Percent: 5.5,
      unlockedLiquidityPercent: 0,
      hasOwnerControl: false,
      isCreatorReported: true,
      otherLaunches: 1,
      clusteredPercent: null,
    });
  });
});
