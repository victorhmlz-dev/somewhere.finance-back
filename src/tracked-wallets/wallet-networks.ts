import type { WalletFamily } from '../generated/prisma/enums.js';

export interface NetworkAsset {
  /** Null for the network's own currency. */
  address: string | null;
  symbol: string;
  name: string;
  decimals: number;
  /** Its id at the price source. Null for a stablecoin, shown as $1. */
  priceId: string | null;
}

/** A network whose wallets can be looked at. Nothing is ever sent to it. */
export interface WalletNetwork {
  key: string;
  name: string;
  family: WalletFamily;
  /** A public node, used unless the configuration gives another. */
  publicRpcUrl: string;
  rpcVariable: string;
  assets: NetworkAsset[];
}

const ether = {
  address: null,
  symbol: 'ETH',
  name: 'Ether',
  decimals: 18,
  priceId: 'ethereum',
};

/**
 * The main networks, whatever the Launchpad is configured with: following a
 * wallet has nothing to do with where launches are read from. Only these
 * assets are read. Anyone can send a worthless token with a made-up price to
 * any wallet, so counting them all would show false totals.
 */
export const WALLET_NETWORKS: WalletNetwork[] = [
  {
    key: 'ethereum',
    name: 'Ethereum',
    family: 'evm',
    publicRpcUrl: 'https://ethereum-rpc.publicnode.com',
    rpcVariable: 'ETHEREUM_RPC_URL',
    assets: [
      ether,
      {
        address: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
        symbol: 'WETH',
        name: 'Wrapped Ether',
        decimals: 18,
        priceId: 'ethereum',
      },
      {
        address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
        symbol: 'USDC',
        name: 'USD Coin',
        decimals: 6,
        priceId: null,
      },
      {
        address: '0xdac17f958d2ee523a2206206994597c13d831ec7',
        symbol: 'USDT',
        name: 'Tether USD',
        decimals: 6,
        priceId: null,
      },
      {
        address: '0x6b175474e89094c44da98b954eedeac495271d0f',
        symbol: 'DAI',
        name: 'Dai',
        decimals: 18,
        priceId: null,
      },
    ],
  },
  {
    key: 'solana',
    name: 'Solana',
    family: 'solana',
    publicRpcUrl: 'https://api.mainnet-beta.solana.com',
    rpcVariable: 'SOLANA_RPC_URL',
    assets: [
      {
        address: null,
        symbol: 'SOL',
        name: 'Solana',
        decimals: 9,
        priceId: 'solana',
      },
      {
        address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        symbol: 'USDC',
        name: 'USD Coin',
        decimals: 6,
        priceId: null,
      },
      {
        address: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
        symbol: 'USDT',
        name: 'Tether USD',
        decimals: 6,
        priceId: null,
      },
    ],
  },
  {
    key: 'bsc',
    name: 'BNB Chain',
    family: 'evm',
    publicRpcUrl: 'https://bsc-rpc.publicnode.com',
    rpcVariable: 'BSC_RPC_URL',
    assets: [
      {
        address: null,
        symbol: 'BNB',
        name: 'BNB',
        decimals: 18,
        priceId: 'binancecoin',
      },
      {
        address: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c',
        symbol: 'WBNB',
        name: 'Wrapped BNB',
        decimals: 18,
        priceId: 'binancecoin',
      },
      {
        address: '0x55d398326f99059ff775485246999027b3197955',
        symbol: 'USDT',
        name: 'Tether USD',
        decimals: 18,
        priceId: null,
      },
      {
        address: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d',
        symbol: 'USDC',
        name: 'USD Coin',
        decimals: 18,
        priceId: null,
      },
    ],
  },
  {
    key: 'robinhood',
    name: 'Robinhood',
    family: 'evm',
    publicRpcUrl: 'https://rpc.mainnet.chain.robinhood.com',
    rpcVariable: 'ROBINHOOD_RPC_URL',
    assets: [
      ether,
      {
        address: '0x0bd7d308f8e1639fab988df18a8011f41eacad73',
        symbol: 'WETH',
        name: 'Wrapped Ether',
        decimals: 18,
        priceId: 'ethereum',
      },
      {
        address: '0x5fc5360d0400a0fd4f2af552add042d716f1d168',
        symbol: 'USDG',
        name: 'Global Dollar',
        decimals: 6,
        priceId: null,
      },
    ],
  },
];
