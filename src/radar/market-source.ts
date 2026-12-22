import {
  type MarketToken,
  pacedRequests,
  type RadarChain,
  toNumber,
} from './radar-token.js';

export type MarketUpdate = Partial<
  Pick<
    MarketToken,
    | 'name'
    | 'symbol'
    | 'logo'
    | 'priceUsd'
    | 'marketCapUsd'
    | 'volume24hUsd'
    | 'liquidityUsd'
    | 'graduationPercent'
  >
>;

/** Where the Radar reads the market from. Tests replace it with a fake. */
export interface MarketSource {
  /** The tokens whose first pool has just opened, newest first. */
  newTokens(chain: RadarChain): Promise<MarketToken[]>;
  /** Today's numbers of up to 30 tokens already known, by address. */
  refresh(
    chain: RadarChain,
    addresses: string[],
  ): Promise<Map<string, MarketUpdate>>;
}

/** Token under which the source is provided, so tests can swap it. */
export const MARKET_SOURCE = Symbol('MARKET_SOURCE');

const API = 'https://api.geckoterminal.com/api/v2/networks';
const NETWORKS: Record<RadarChain, string> = {
  ethereum: 'eth',
  solana: 'solana',
  bsc: 'bsc',
  robinhood: 'robinhood',
};
/** Exchanges of the source that are launchpads, or versions of one. */
const LAUNCHPADS: Record<string, { id: string; name: string }> = {
  'pump-fun': { id: 'pumpfun', name: 'pump.fun' },
  'four-meme': { id: 'fourmeme', name: 'four.meme' },
  'pons-v2': { id: 'pons', name: 'Pons' },
  'pons-v3': { id: 'pons', name: 'Pons' },
  'long-xyz': { id: 'long', name: 'LONG' },
  'bags-fm': { id: 'bags', name: 'Bags' },
};
const MAX_NAME_LENGTH = 60;
const MAX_SYMBOL_LENGTH = 20;

interface Resource {
  id: string;
  type: string;
  attributes: Record<string, unknown>;
  relationships?: Record<string, { data?: { id: string } | { id: string }[] }>;
}

interface Answer {
  data?: Resource[];
  included?: Resource[];
}

const relatedId = (resource: Resource, name: string) => {
  const data = resource.relationships?.[name]?.data;
  return Array.isArray(data) ? data[0]?.id : data?.id;
};

/** Names are written by whoever launches the token: kept short. */
const cleanText = (value: unknown, maxLength: number) =>
  (typeof value === 'string' ? value : '').trim().slice(0, maxLength);

const toLogo = (value: unknown) =>
  typeof value === 'string' && value.startsWith('https://') ? value : null;

const volume24h = (attributes: Record<string, unknown>) =>
  toNumber((attributes.volume_usd as { h24?: unknown } | undefined)?.h24);

const marketCap = (attributes: Record<string, unknown>) =>
  toNumber(attributes.market_cap_usd) ?? toNumber(attributes.fdv_usd);

function toLaunchpad(dex: Resource | undefined) {
  if (!dex) return { id: 'unknown', name: 'DEX' };
  // "Uniswap V4 (Robinhood)": the network is already shown beside it
  const name = cleanText(dex.attributes.name, MAX_NAME_LENGTH).replace(
    / \(.*\)$/,
    '',
  );
  return (
    // The source has one id per network for the same exchange
    LAUNCHPADS[dex.id] ?? { id: name.toLowerCase().replaceAll(' ', '-'), name }
  );
}

export function readNewTokens(
  chain: RadarChain,
  { data = [], included = [] }: Answer,
): MarketToken[] {
  const find = (type: string, id: string | undefined) =>
    included.find((item) => item.type === type && item.id === id);

  return data.flatMap((pool) => {
    const token = find('token', relatedId(pool, 'base_token'));
    const pair = find('token', relatedId(pool, 'quote_token'));
    const launchedAt = pool.attributes.pool_created_at;
    const address = token?.attributes.address;
    if (typeof address !== 'string' || typeof launchedAt !== 'string')
      return [];
    // A new pool of a token already listed elsewhere is not a launch
    if (token?.attributes.coingecko_coin_id) return [];

    const symbol = cleanText(token?.attributes.symbol, MAX_SYMBOL_LENGTH);
    return [
      {
        chain,
        address,
        name: cleanText(token?.attributes.name, MAX_NAME_LENGTH) || symbol,
        symbol,
        logo: toLogo(token?.attributes.image_url),
        launchpad: toLaunchpad(find('dex', relatedId(pool, 'dex'))),
        pairSymbol: cleanText(pair?.attributes.symbol, MAX_SYMBOL_LENGTH),
        launchedAt,
        priceUsd: toNumber(pool.attributes.base_token_price_usd),
        marketCapUsd: marketCap(pool.attributes),
        volume24hUsd: volume24h(pool.attributes),
        liquidityUsd: toNumber(pool.attributes.reserve_in_usd),
        graduationPercent: null,
      },
    ];
  });
}

export function readUpdates({
  data = [],
  included = [],
}: Answer): Map<string, MarketUpdate> {
  return new Map(
    data.map((token) => {
      const { attributes } = token;
      const poolId = relatedId(token, 'top_pools');
      const pool = included.find(
        (item) => item.type === 'pool' && item.id === poolId,
      );
      const curve = attributes.launchpad_details as
        { graduation_percentage?: unknown; completed?: unknown } | undefined;
      const progress = toNumber(curve?.graduation_percentage);
      const curvePercent =
        progress === null ? null : Math.min(Math.max(progress, 0), 100);

      const current: MarketUpdate = {
        name: cleanText(attributes.name, MAX_NAME_LENGTH) || undefined,
        symbol: cleanText(attributes.symbol, MAX_SYMBOL_LENGTH) || undefined,
        logo: toLogo(attributes.image_url),
        priceUsd: toNumber(attributes.price_usd),
        marketCapUsd: marketCap(attributes),
        volume24hUsd:
          volume24h(attributes) ?? (pool ? volume24h(pool.attributes) : null),
        liquidityUsd:
          toNumber(attributes.total_reserve_in_usd) ??
          toNumber(pool?.attributes.reserve_in_usd),
        graduationPercent: curve?.completed ? 100 : curvePercent,
      };
      // What is missing now does not erase what was already known
      const update = Object.fromEntries(
        Object.entries(current).filter(
          ([, value]) => value !== null && value !== undefined,
        ),
      );
      return [String(attributes.address), update];
    }),
  );
}

/**
 * The Radar and the Dev Score share the source's small allowance: one
 * request at a time, with a gap between them.
 */
const GECKO_GAP_MS = 2_500;
const askGecko = pacedRequests(GECKO_GAP_MS);

/** GeckoTerminal's public market data. Nothing about a user is sent. */
export const geckoTerminalMarket: MarketSource = {
  async newTokens(chain) {
    const answer = await askGecko(
      `${API}/${NETWORKS[chain]}/new_pools?include=base_token,quote_token,dex`,
    );
    return readNewTokens(chain, answer as Answer);
  },
  async refresh(chain, addresses) {
    if (addresses.length === 0) return new Map();
    const list = encodeURIComponent(addresses.join(','));
    const answer = await askGecko(
      `${API}/${NETWORKS[chain]}/tokens/multi/${list}?include=top_pools`,
    );
    return readUpdates(answer as Answer);
  },
};
