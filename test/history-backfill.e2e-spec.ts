import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import {
  CREATION_SOURCE,
  type Creation,
  type CreationSource,
} from '../src/dev-score/creation-source.js';
import { HistoryBackfillService } from '../src/dev-score/history-backfill.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  MARKET_SOURCE,
  type MarketSource,
  type MarketUpdate,
} from '../src/radar/market-source.js';
import { apiClient, signIn, type TestSession } from './session.js';
import {
  createEvmWallet,
  createSolanaWallet,
  type TestWallet,
} from './wallets.js';

const DAY_MS = 24 * 60 * 60_000;
const newContract = () => `0x${randomBytes(20).toString('hex')}`;

// The history of a linked wallet, read once from the explorer: the contracts
// it deployed that the market trades count as its launches. The explorer and
// the market are fakes.
describe('Wallet history backfill (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let backfill: HistoryBackfillService;
  const histories = new Map<string, Creation[] | null>();
  const asked: string[] = [];
  const traded = new Map<string, MarketUpdate>();

  const creations: CreationSource = {
    chains: ['ethereum'],
    creationsBy: async (_chain, address) => {
      asked.push(address);
      return histories.has(address) ? (histories.get(address) ?? null) : [];
    },
  };
  const market: MarketSource = {
    newTokens: async () => [],
    refresh: async (_chain, addresses) =>
      new Map(
        addresses.flatMap((address) => {
          const update = traded.get(address);
          return update ? [[address, update] as const] : [];
        }),
      ),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(CREATION_SOURCE)
      .useValue(creations)
      .overrideProvider(MARKET_SOURCE)
      .useValue(market)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    backfill = app.get(HistoryBackfillService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('records the tokens a wallet deployed before Somewhere, and nothing else', async () => {
    const wallet = createEvmWallet();
    const address = wallet.address.toLowerCase();
    await signIn(app, wallet);
    const token = newContract();
    const plainContract = newContract();
    const deployedAt = new Date(Date.now() - 400 * DAY_MS);
    histories.set(address, [
      { address: token, createdAt: deployedAt },
      { address: plainContract, createdAt: deployedAt },
    ]);
    traded.set(token, { marketCapUsd: 12_000 });

    expect(await backfill.scan('ethereum', address)).toBe(true);

    const launches = await prisma.tokenLaunch.findMany({
      where: { creatorAddress: address },
    });
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({
      chain: 'ethereum',
      tokenAddress: token,
      observedFromLaunch: false,
      launchedAt: deployedAt,
    });
    const scan = await prisma.walletHistoryScan.findUnique({
      where: { chain_address: { chain: 'ethereum', address } },
    });
    expect(scan?.found).toBe(1);

    // Read again later: the launch is not counted twice
    expect(await backfill.scan('ethereum', address)).toBe(true);
    expect(
      await prisma.tokenLaunch.count({ where: { creatorAddress: address } }),
    ).toBe(1);
  });

  it('leaves a wallet to be read again when the explorer does not answer', async () => {
    const wallet = createEvmWallet();
    const address = wallet.address.toLowerCase();
    await signIn(app, wallet);
    histories.set(address, null);

    expect(await backfill.scan('ethereum', address)).toBe(false);
    expect(
      await prisma.walletHistoryScan.findUnique({
        where: { chain_address: { chain: 'ethereum', address } },
      }),
    ).toBeNull();
  });

  it('reads each wallet of its family once, until it is due again', async () => {
    const evm = createEvmWallet();
    const solana = createSolanaWallet();
    await Promise.all([signIn(app, evm), signIn(app, solana)]);
    const evmAddress = evm.address.toLowerCase();
    const now = new Date();

    // Runs until every wallet waiting is read, as the timer would
    const readAll = async (at: Date) => {
      for (let run = 0; run < 100; run++) {
        if ((await backfill.scanNext(at)) === 0) break;
      }
    };
    asked.length = 0;
    await readAll(now);
    expect(asked).toContain(evmAddress);
    expect(asked).not.toContain(solana.address);

    asked.length = 0;
    await backfill.scanNext(now);
    expect(asked).not.toContain(evmAddress);

    // A month later it is read again, for what it launched since
    await readAll(new Date(now.getTime() + 31 * DAY_MS));
    expect(asked).toContain(evmAddress);
  });

  const link = async (session: TestSession, wallet: TestWallet) => {
    const challenge = await apiClient(app, session)
      .post('/users/me/wallets/challenge')
      .send({ family: wallet.family, address: wallet.address })
      .expect(201);
    const { nonce, message } = challenge.body as {
      nonce: string;
      message: string;
    };
    await apiClient(app, session)
      .post('/users/me/wallets')
      .send({ nonce, signature: await wallet.sign(message) })
      .expect(201);
  };
  const unlink = (session: TestSession, wallet: TestWallet) =>
    apiClient(app, session)
      .delete('/users/me/wallets')
      .send({ family: wallet.family, address: wallet.address });

  it('reads a wallet before it leaves an account, so old launches are not washed', async () => {
    const owner = await signIn(app, createEvmWallet());
    const oldCreator = createEvmWallet();
    const quiet = createEvmWallet();
    await link(owner, oldCreator);
    await link(owner, quiet);

    // Launched a token long ago, still unread when asked to leave
    const token = newContract();
    histories.set(oldCreator.address.toLowerCase(), [
      { address: token, createdAt: new Date(Date.now() - 200 * DAY_MS) },
    ]);
    traded.set(token, { marketCapUsd: 0 });
    await unlink(owner, oldCreator).expect(409);

    // A wallet the explorer cannot read yet stays, until it can
    histories.set(quiet.address.toLowerCase(), null);
    await unlink(owner, quiet).expect(503);
    histories.set(quiet.address.toLowerCase(), []);
    await unlink(owner, quiet).expect(200);
  });
});
