import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { apiClient, signIn, type TestSession } from './session.js';
import {
  createEvmWallet,
  createSolanaWallet,
  type TestWallet,
} from './wallets.js';

// More wallets for one account, each proved by its own signature, and the
// ways it must not be abused. Needs the database from `npm run db:up`.
describe('Wallet links (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let owner: TestSession;
  let other: TestSession;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    [owner, other] = await Promise.all(
      [createEvmWallet(), createEvmWallet()].map((wallet) =>
        signIn(app, wallet),
      ),
    );
  });

  afterAll(async () => {
    await app.close();
  });

  const challengeFor = async (session: TestSession, wallet: TestWallet) => {
    const response = await apiClient(app, session)
      .post('/users/me/wallets/challenge')
      .send({ family: wallet.family, address: wallet.address })
      .expect(201);
    return response.body as { nonce: string; message: string };
  };

  const link = async (
    session: TestSession,
    wallet: TestWallet,
    status: number,
  ) => {
    const { nonce, message } = await challengeFor(session, wallet);
    return apiClient(app, session)
      .post('/users/me/wallets')
      .send({ nonce, signature: await wallet.sign(message) })
      .expect(status);
  };

  it('links an EVM and a Solana wallet, each signing a message that names the account', async () => {
    const evm = createEvmWallet();
    const solana = createSolanaWallet();

    const { message } = await challengeFor(owner, evm);
    expect(message).toContain(`@${owner.user.handle}`);

    const linkedEvm = await link(owner, evm, 201);
    expect(linkedEvm.body.wallets).toContainEqual(
      expect.objectContaining({
        family: 'evm',
        address: evm.address.toLowerCase(),
        isPrimary: false,
        isPublic: false,
      }),
    );
    const linkedSolana = await link(owner, solana, 201);
    expect(linkedSolana.body.wallets).toHaveLength(3);

    // The linked wallet now signs in to the same account
    const session = await signIn(app, evm);
    expect(session.user.id).toBe(owner.user.id);
  });

  it('never takes a wallet of another account, nor links the same one twice', async () => {
    const wallet = createEvmWallet();
    await link(other, wallet, 201);

    await apiClient(app, owner)
      .post('/users/me/wallets/challenge')
      .send({ family: 'evm', address: wallet.address })
      .expect(409);
    await apiClient(app, other)
      .post('/users/me/wallets/challenge')
      .send({ family: 'evm', address: wallet.address })
      .expect(409);
  });

  it('rejects a signature of another wallet, a reused challenge and a challenge of another account', async () => {
    const wallet = createEvmWallet();
    const impostor = createEvmWallet();
    const { nonce, message } = await challengeFor(owner, wallet);

    // Signed by a wallet that is not the one being linked
    await apiClient(app, owner)
      .post('/users/me/wallets')
      .send({ nonce, signature: await impostor.sign(message) })
      .expect(401);
    // The challenge of one account is useless to another
    await apiClient(app, other)
      .post('/users/me/wallets')
      .send({ nonce, signature: await wallet.sign(message) })
      .expect(401);

    const signature = await wallet.sign(message);
    await apiClient(app, owner)
      .post('/users/me/wallets')
      .send({ nonce, signature })
      .expect(201);
    // Replayed
    await apiClient(app, owner)
      .post('/users/me/wallets')
      .send({ nonce, signature })
      .expect(401);
  });

  it('keeps sign-in and link challenges apart', async () => {
    const wallet = createEvmWallet();
    // A link challenge, signed, does not open a session
    const linkChallenge = await challengeFor(owner, wallet);
    await request(app.getHttpServer())
      .post('/auth/verify')
      .send({
        nonce: linkChallenge.nonce,
        signature: await wallet.sign(linkChallenge.message),
      })
      .expect(401);

    // A sign-in challenge, signed, does not link a wallet
    const signInChallenge = await request(app.getHttpServer())
      .post('/auth/challenge')
      .send({ family: 'evm', address: wallet.address })
      .expect(201);
    await apiClient(app, owner)
      .post('/users/me/wallets')
      .send({
        nonce: signInChallenge.body.nonce,
        signature: await wallet.sign(signInChallenge.body.message),
      })
      .expect(401);
  });

  it('unlinks a wallet, but not the main one nor one that launched tokens', async () => {
    const quiet = createEvmWallet();
    const creator = createEvmWallet();
    await link(owner, quiet, 201);
    await link(owner, creator, 201);
    await prisma.tokenLaunch.create({
      data: {
        chain: 'ethereum',
        tokenAddress: `0x${randomBytes(20).toString('hex')}`,
        creatorAddress: creator.address.toLowerCase(),
        launchedAt: new Date(),
        observedFromLaunch: true,
      },
    });

    const api = apiClient(app, owner);
    const unlinked = await api
      .delete('/users/me/wallets')
      .send({ family: 'evm', address: quiet.address })
      .expect(200);
    expect(
      unlinked.body.wallets.map(
        (wallet: { address: string }) => wallet.address,
      ),
    ).not.toContain(quiet.address.toLowerCase());

    await api
      .delete('/users/me/wallets')
      .send({ family: 'evm', address: creator.address })
      .expect(409);
    const me = await api.get('/auth/me').expect(200);
    const main = me.body.wallets.find(
      (wallet: { isPrimary: boolean }) => wallet.isPrimary,
    );
    await api
      .delete('/users/me/wallets')
      .send({ family: 'evm', address: main.address })
      .expect(409);
    // Someone else's wallet does not exist for this account
    const othersMe = await apiClient(app, other).get('/auth/me').expect(200);
    await api
      .delete('/users/me/wallets')
      .send({ family: 'evm', address: othersMe.body.wallets[0].address })
      .expect(404);
  });

  it('only lets a signed-in user link wallets', async () => {
    await apiClient(app)
      .post('/users/me/wallets/challenge')
      .send({ family: 'evm', address: createEvmWallet().address })
      .expect(401);
  });
});
