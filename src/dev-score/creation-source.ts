import type { EtherscanChain } from '../config/env.js';
import type { RadarChain } from '../radar/radar-token.js';

/** A token contract a wallet deployed itself, and when. */
export interface Creation {
  address: string;
  createdAt: Date;
}

/**
 * The contracts a wallet created on a network, from its whole history:
 * what lets the Dev Score count launches older than Somewhere. Null when
 * the source cannot answer for that network (not covered, or no plan for
 * it): the wallet is asked again later.
 */
export interface CreationSource {
  readonly chains: readonly RadarChain[];
  creationsBy(chain: RadarChain, address: string): Promise<Creation[] | null>;
}

/** Token under which the source is provided, so tests can swap it. */
export const CREATION_SOURCE = Symbol('CREATION_SOURCE');

const ETHERSCAN = 'https://api.etherscan.io/v2/api';
/** Etherscan's chain ids of the Radar's EVM networks. */
const ETHERSCAN_CHAIN_IDS: Record<EtherscanChain, number> = {
  ethereum: 1,
  bsc: 56,
  robinhood: 4663,
};
/** The free plan allows 3 calls a second. */
const ETHERSCAN_GAP_MS = 400;
const PAGE_SIZE = 1000;
/** Up to the 5,000 most recent transactions of a wallet. */
const MAX_PAGES = 5;

interface EtherscanAnswer {
  status?: string;
  message?: string;
  result?: unknown;
}

interface EtherscanTransaction {
  to?: string;
  contractAddress?: string;
  isError?: string;
  timeStamp?: string;
}

/**
 * Contracts deployed by the wallet itself (a transaction with no recipient
 * that created a contract). Tokens made through a launchpad's factory are
 * not among them: the Radar sees those, with their creator, as they open.
 */
export function etherscanCreations(
  apiKey: string,
  chains: readonly EtherscanChain[] = ['ethereum'],
): CreationSource {
  let last: Promise<unknown> = Promise.resolve();
  const ask = (params: Record<string, string>): Promise<EtherscanAnswer> => {
    const url = new URL(ETHERSCAN);
    Object.entries({ ...params, apikey: apiKey }).forEach(([name, value]) =>
      url.searchParams.set(name, value),
    );
    const answer = last.then(async () => {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(15_000),
      });
      // The address carries the key: only the status is ever told
      if (!response.ok)
        throw new Error(`Etherscan answered ${response.status}`);
      return (await response.json()) as EtherscanAnswer;
    });
    last = answer
      .catch(() => undefined)
      .then(
        () => new Promise((resolve) => setTimeout(resolve, ETHERSCAN_GAP_MS)),
      );
    return answer;
  };

  return {
    chains,
    async creationsBy(chain, address) {
      if (!(chains as readonly RadarChain[]).includes(chain)) return null;
      const chainId = ETHERSCAN_CHAIN_IDS[chain as EtherscanChain];
      const creations: Creation[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const answer = await ask({
          chainid: String(chainId),
          module: 'account',
          action: 'txlist',
          address,
          page: String(page),
          offset: String(PAGE_SIZE),
          sort: 'desc',
        });
        if (!Array.isArray(answer.result)) {
          // "No transactions found" is an empty history, not a failure
          if (/no transactions found/i.test(answer.message ?? '')) break;
          // A network outside the plan, a limit: asked again another day
          return null;
        }
        const transactions = answer.result as EtherscanTransaction[];
        for (const transaction of transactions) {
          if (
            !transaction.to &&
            transaction.contractAddress &&
            transaction.isError === '0'
          ) {
            creations.push({
              address: transaction.contractAddress.toLowerCase(),
              createdAt: new Date(Number(transaction.timeStamp) * 1000),
            });
          }
        }
        if (transactions.length < PAGE_SIZE) break;
      }
      return creations;
    },
  };
}

/** Without a key there is no source: history starts with the Radar. */
export const noCreations: CreationSource = {
  chains: [],
  creationsBy: async () => null,
};
