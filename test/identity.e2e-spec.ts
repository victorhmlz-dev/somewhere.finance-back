import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { LaunchHistoryService } from '../src/dev-score/launch-history.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  MARKET_SOURCE,
  type MarketSource,
  type MarketUpdate,
} from '../src/radar/market-source.js';
import { type RadarToken, UNCHECKED_SAFETY } from '../src/radar/radar-token.js';
import { SAFETY_SOURCE } from '../src/radar/safety-source.js';
import { apiClient, signIn, type TestSession } from './session.js';
import { createEvmWallet } from './wallets.js';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const newToken = () => `0x${randomBytes(20).toString('hex')}`;

// Identity on chain: launches followed for the Dev Score, wallets shown on
// the profile and projects claimed by their creators. The market and the
// safety source are fakes.
describe('Identity, Dev Score and projects (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let history: LaunchHistoryService;
  let creator: TestSession;
  let stranger: TestSession;
  const creatorWallet = createEvmWallet();
  const creatorAddress = creatorWallet.address.toLowerCase();
  const creators = new Map<string, string>();
  const updates = new Map<string, MarketUpdate>();
  const market: MarketSource = {
    newTokens: async () => [],
    refresh: async () => updates,
  };

  const radarToken = (address: string, ageMs: number): RadarToken => ({
    id: `ethereum:${address}`,
    chain: 'ethereum',
    address,
    name: `Token ${address.slice(2, 6)}`,
    symbol: 'TKN',
    logo: null,
    launchpad: { id: 'uniswap-v2', name: 'Uniswap V2' },
    pairSymbol: 'WETH',
    launchedAt: new Date(Date.now() - ageMs).toISOString(),
    priceUsd: 1,
    marketCapUsd: 50_000,
    volume24hUsd: 1_000,
    liquidityUsd: 20_000,
    graduationPercent: null,
    holders: null,
    creatorAddress: creatorWallet.address,
    safety: UNCHECKED_SAFETY,
    checkedAt: null,
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MARKET_SOURCE)
      .useValue(market)
      .overrideProvider(SAFETY_SOURCE)
      .useValue(async (_chain: string, address: string) => {
        const owner = creators.get(address.toLowerCase());
        return owner
          ? {
              holders: null,
              creatorAddress: owner,
              creatorLaunches: [],
              safety: UNCHECKED_SAFETY,
            }
          : null;
      })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    history = app.get(LaunchHistoryService);
    [creator, stranger] = await Promise.all([
      signIn(app, creatorWallet),
      signIn(app, createEvmWallet()),
    ]);
  });

  afterAll(async () => {
    await app.close();
  });

  const api = (session?: TestSession) => apiClient(app, session);

  it('rates a creator from its followed launches, hidden wallets included', async () => {
    // Three old launches that kept trading, seen when the Radar started
    for (const address of [newToken(), newToken(), newToken()]) {
      await prisma.tokenLaunch.create({
        data: {
          chain: 'ethereum',
          tokenAddress: address,
          creatorAddress,
          launchedAt: new Date(Date.now() - 40 * DAY_MS),
          observedFromLaunch: true,
          survived7d: true,
          survived30d: true,
        },
      });
    }
    // A new one, seen by the Radar, whose liquidity is then pulled
    const pulled = newToken();
    await history.recordFromRadar(radarToken(pulled, 2 * HOUR_MS));
    await prisma.tokenLaunch.update({
      where: {
        chain_tokenAddress: { chain: 'ethereum', tokenAddress: pulled },
      },
      data: { nextCheckAt: new Date(Date.now() - 1000) },
    });
    updates.set(pulled, { liquidityUsd: 150, priceUsd: 0.01 });
    expect(await history.followUpNext()).toBeGreaterThan(0);

    const { body } = await api()
      .get(`/users/${creator.user.handle}/identity`)
      .expect(200);
    expect(body.devScore).toMatchObject({
      level: 'risk',
      stats: { launches: 4, rugs: 1 },
    });
    expect(body.devScore.score).toBeGreaterThan(0);
    // The wallet is not shown, so neither are its launches
    expect(body.wallets).toEqual([]);
    expect(body.launches).toEqual([]);

    const radar = await api()
      .get(`/radar/creators/${creatorAddress}`)
      .expect(200);
    expect(radar.body.devScore.stats.rugs).toBe(1);
    expect(radar.body.history[0]).toMatchObject({
      address: pulled,
      outcome: 'rug',
    });
  });

  it('shows a wallet on the profile only when its owner chooses', async () => {
    await api(creator)
      .patch('/users/me/wallets')
      .send({ address: creatorWallet.address, isPublic: true })
      .expect(204);
    const { body } = await api()
      .get(`/users/${creator.user.handle}/identity`)
      .expect(200);
    expect(body.wallets).toEqual([{ family: 'evm', address: creatorAddress }]);
    expect(body.launches).toHaveLength(4);

    await api(stranger)
      .patch('/users/me/wallets')
      .send({ address: creatorWallet.address, isPublic: true })
      .expect(404);
    await api()
      .patch('/users/me/wallets')
      .send({ address: creatorWallet.address, isPublic: true })
      .expect(401);
  });

  it('lets only the creator claim a token, and ties the wallet to the project', async () => {
    const token = newToken();
    creators.set(token, creatorWallet.address);
    await api(creator)
      .patch('/users/me/wallets')
      .send({ address: creatorWallet.address, isPublic: false })
      .expect(204);

    await api(stranger)
      .post('/projects')
      .send({ chain: 'ethereum', tokenAddress: token })
      .expect(403);
    const claimed = await api(creator)
      .post('/projects')
      .send({
        chain: 'ethereum',
        tokenAddress: token.toUpperCase().replace('0X', '0x'),
      })
      .expect(201);
    expect(claimed.body).toMatchObject({ tokenAddress: token, creatorAddress });
    await api(creator)
      .post('/projects')
      .send({ chain: 'ethereum', tokenAddress: token })
      .expect(409);

    const { body } = await api()
      .get(`/users/${creator.user.handle}/identity`)
      .expect(200);
    expect(body.projects).toEqual([
      expect.objectContaining({ tokenAddress: token }),
    ]);
    // Claiming made the wallet public, and it stays so while the project lasts
    expect(body.wallets).toHaveLength(1);
    await api(creator)
      .patch('/users/me/wallets')
      .send({ address: creatorWallet.address, isPublic: false })
      .expect(409);

    await api(stranger).delete(`/projects/${claimed.body.id}`).expect(404);
    await api(creator).delete(`/projects/${claimed.body.id}`).expect(204);
    await api(creator)
      .patch('/users/me/wallets')
      .send({ address: creatorWallet.address, isPublic: false })
      .expect(204);
  });

  it('refuses a token whose creator is unknown, or an address that is not one', async () => {
    await api(creator)
      .post('/projects')
      .send({ chain: 'ethereum', tokenAddress: newToken() })
      .expect(422);
    await api(creator)
      .post('/projects')
      .send({ chain: 'ethereum', tokenAddress: 'nope' })
      .expect(400);
    await api(creator)
      .post('/projects')
      .send({ chain: 'polygon', tokenAddress: newToken() })
      .expect(400);
  });

  it('sums up trust for the card beside the author, confirmed reports included', async () => {
    // Moderators confirm a report on one of the launches still trading
    const kept = await prisma.tokenLaunch.findFirstOrThrow({
      where: { creatorAddress, liquidityPulledAt: null },
    });
    await prisma.rugReport.create({
      data: {
        reporterId: stranger.user.id,
        chain: kept.chain,
        tokenAddress: kept.tokenAddress,
        reason: 'creator_dumped',
        status: 'confirmed',
      },
    });

    const [{ body: trust }, { body: identity }] = await Promise.all([
      api()
        .get(`/users/${creator.user.handle.toUpperCase()}/trust`)
        .expect(200),
      api().get(`/users/${creator.user.handle}/identity`).expect(200),
    ]);
    expect(trust).toMatchObject({
      handle: creator.user.handle,
      identityVerified: false,
      verified: false,
      devScore: {
        score: identity.devScore.score,
        level: identity.devScore.level,
      },
      launches: 4,
      rugs: 2,
      confirmedReports: 1,
      wallets: identity.wallets.length,
      projects: identity.projects.length,
    });
    // Only figures: no list of wallets or launches
    expect(trust).not.toHaveProperty('reasons');
    expect(Array.isArray(trust.wallets)).toBe(false);
  });

  it('answers 404 for an identity nobody has', async () => {
    await api().get('/users/nobody_here_x/identity').expect(404);
    await api().get('/users/nobody_here_x/trust').expect(404);
  });
});
