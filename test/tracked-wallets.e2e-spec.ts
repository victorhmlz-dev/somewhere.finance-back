import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { parseEther } from 'viem';
import { PRICE_SOURCE } from '../src/balances/prices.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import type { WalletNetwork } from '../src/tracked-wallets/wallet-networks.js';
import { WALLET_READER } from '../src/tracked-wallets/wallet-reader.js';
import { apiClient, signIn, type TestSession } from './session.js';
import { createEvmWallet, createSolanaWallet } from './wallets.js';

// Needs the database from `npm run db:up`. Networks and prices are fakes.
describe('Tracked wallets (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let session: TestSession;
  const own = createEvmWallet();
  const followed = createSolanaWallet();
  const otherUser = createEvmWallet();

  // One unit of each network's own currency for everyone; Robinhood is down
  const readWallet = vi.fn(async (network: WalletNetwork) => {
    if (network.key === 'robinhood') throw new Error('node down');
    return network.assets.map((asset) =>
      asset.address === null
        ? network.family === 'evm'
          ? parseEther('1')
          : 1_000_000_000n
        : 0n,
    );
  });

  beforeAll(async () => {
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(WALLET_READER)
      .useValue(readWallet)
      .overrideProvider(PRICE_SOURCE)
      .useValue(
        async () =>
          new Map([
            ['ethereum', 2000],
            ['solana', 100],
          ]),
      )
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true }));
    await app.init();
    prisma = app.get(PrismaService);
    session = await signIn(app, own);
  });

  afterAll(async () => {
    const addresses = [own, otherUser].map((w) => w.address.toLowerCase());
    await prisma.user.deleteMany({
      where: { wallets: { some: { address: { in: addresses } } } },
    });
    await prisma.authChallenge.deleteMany({
      where: { address: { in: addresses } },
    });
    await app.close();
  });

  it('adds up the own wallet and the followed ones', async () => {
    const api = apiClient(app, session);
    await api
      .post('/tracked-wallets')
      .send({ address: ` ${followed.address} `, label: 'Savings' })
      .expect(201);

    const { body } = await api.get('/tracked-wallets').expect(200);
    // 1 ETH and 1 SOL; 1 BNB has no price, so it is listed without dollars
    expect(body.totalUsd).toBe(2100);
    expect(body.wallets).toEqual([
      expect.objectContaining({ isOwn: true, totalUsd: 2000 }),
      expect.objectContaining({
        address: followed.address,
        label: 'Savings',
        family: 'solana',
        isOwn: false,
        totalUsd: 100,
      }),
    ]);
    expect(
      body.holdings.map((item: { asset: { symbol: string }; usd: number }) => [
        item.asset.symbol,
        item.usd,
      ]),
    ).toEqual([
      ['ETH', 2000],
      ['SOL', 100],
      ['BNB', null],
    ]);
    expect(body.unavailable).toEqual(['robinhood']);
  });

  it('does not read the networks again for a minute', async () => {
    const reads = () =>
      readWallet.mock.calls.filter(([network]) => network.key === 'ethereum')
        .length;
    const before = reads();
    await apiClient(app, session).get('/tracked-wallets').expect(200);
    expect(reads()).toBe(before);
  });

  it('rejects what is not an address, and the same one twice', async () => {
    const api = apiClient(app, session);
    const add = (address: string) =>
      api.post('/tracked-wallets').send({ address });
    await add('0x1234').expect(400);
    await add('not a wallet').expect(400);
    await add(followed.address).expect(409);
    // The one they sign in with is already there, in any case
    await add(own.address.toUpperCase().replace('0X', '0x')).expect(409);
  });

  it('lets only its owner remove it', async () => {
    const api = apiClient(app, session);
    const stranger = apiClient(app, await signIn(app, otherUser));
    const { body } = await api.get('/tracked-wallets').expect(200);
    const { id } = body.wallets[1];

    await stranger.delete(`/tracked-wallets/${id}`).expect(404);
    await api.delete(`/tracked-wallets/${id}`).expect(204);
    const after = await api.get('/tracked-wallets').expect(200);
    expect(after.body.wallets).toHaveLength(1);
  });

  it('limits how many can be followed', async () => {
    const api = apiClient(app, session);
    for (let count = 0; count < 10; count += 1) {
      const { address } = createEvmWallet();
      await api.post('/tracked-wallets').send({ address }).expect(201);
    }
    const { address } = createEvmWallet();
    await api.post('/tracked-wallets').send({ address }).expect(400);
  });

  it('needs a session', async () => {
    await apiClient(app).get('/tracked-wallets').expect(401);
  });
});
