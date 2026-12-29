import { createPublicClient, erc20Abi, http, type Hex } from 'viem';
import type { NetworkAsset, WalletNetwork } from './wallet-networks.js';

/**
 * Reads how much a wallet holds of each asset of a network, in the same
 * order as its `assets`. Tests replace it with a fake.
 */
export type WalletReader = (
  network: WalletNetwork,
  rpcUrl: string,
  wallet: string,
) => Promise<bigint[]>;

/** Token under which the reader is provided, so tests can swap it. */
export const WALLET_READER = Symbol('WALLET_READER');

const TIMEOUT_MS = 10_000;

function readEvm(
  { assets }: WalletNetwork,
  rpcUrl: string,
  wallet: string,
): Promise<bigint[]> {
  const client = createPublicClient({
    transport: http(rpcUrl, { batch: true, timeout: TIMEOUT_MS }),
  });
  return Promise.all(
    assets.map(({ address }) =>
      address === null
        ? client.getBalance({ address: wallet as Hex })
        : client.readContract({
            address: address as Hex,
            abi: erc20Abi,
            functionName: 'balanceOf',
            args: [wallet as Hex],
          }),
    ),
  );
}

async function askSolana(
  rpcUrl: string,
  method: string,
  params: unknown[],
): Promise<unknown> {
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Solana answered ${response.status}`);
  const body = (await response.json()) as {
    result?: { value: unknown };
    error?: { message?: string };
  };
  if (!body.result) throw new Error(body.error?.message ?? 'No result');
  return body.result.value;
}

interface SolanaTokenAccount {
  account: {
    data: { parsed: { info: { tokenAmount: { amount: string } } } };
  };
}

function readSolana(
  { assets }: WalletNetwork,
  rpcUrl: string,
  wallet: string,
): Promise<bigint[]> {
  const read = async ({ address }: NetworkAsset): Promise<bigint> => {
    if (address === null) {
      return BigInt(
        (await askSolana(rpcUrl, 'getBalance', [wallet])) as number,
      );
    }
    // A wallet can hold the same token in several accounts
    const accounts = (await askSolana(rpcUrl, 'getTokenAccountsByOwner', [
      wallet,
      { mint: address },
      { encoding: 'jsonParsed' },
    ])) as SolanaTokenAccount[];
    return accounts.reduce(
      (total, { account }) =>
        total + BigInt(account.data.parsed.info.tokenAmount.amount),
      0n,
    );
  };
  return Promise.all(assets.map(read));
}

export const readWalletFromRpc: WalletReader = (network, rpcUrl, wallet) =>
  network.family === 'evm'
    ? readEvm(network, rpcUrl, wallet)
    : readSolana(network, rpcUrl, wallet);
