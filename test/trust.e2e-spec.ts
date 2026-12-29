import { createHmac } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { POINTS_FOR, VERIFIED_MULTIPLIER } from '../src/points/points-rules.js';
import {
  FETCH_SESSION_STATUS,
  START_SESSION,
} from '../src/verification/didit.js';
import { apiClient, signIn, type TestSession } from './session.js';
import { createEvmWallet } from './wallets.js';

const WEBHOOK_SECRET = 'test-webhook-secret';

// Identity verification, rug reports and the Points they give. Needs the
// database from `npm run db:up`; Didit is a fake.
describe('Verification, rug reports and Points (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let verified: TestSession;
  let unverified: TestSession;
  let moderator: TestSession;
  let withoutWebhook: TestSession;
  const wallets = [
    createEvmWallet(),
    createEvmWallet(),
    createEvmWallet(),
    createEvmWallet(),
  ];
  // What the fake Didit answers when asked about a session
  const diditStatuses = new Map<string, string>();
  const askedSessions: string[] = [];
  const token = `0x${'ab'.repeat(20)}`;
  const previous = { ...process.env };

  const signedWebhook = (body: object) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const sorted = JSON.stringify(body, Object.keys(body).sort());
    return {
      timestamp,
      signature: createHmac('sha256', WEBHOOK_SECRET)
        .update(sorted)
        .digest('hex'),
    };
  };

  beforeAll(async () => {
    process.env.DIDIT_API_KEY = 'key';
    process.env.DIDIT_WORKFLOW_ID = 'workflow';
    process.env.DIDIT_WEBHOOK_SECRET = WEBHOOK_SECRET;
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(START_SESSION)
      .useValue(async (_config: unknown, userId: string) => ({
        sessionId: `session-${userId}`,
        url: 'https://verify.didit.me/session/test',
      }))
      .overrideProvider(FETCH_SESSION_STATUS)
      .useValue(async (_config: unknown, sessionId: string) => {
        askedSessions.push(sessionId);
        return diditStatuses.get(sessionId) ?? 'Not Started';
      })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    [verified, unverified, moderator, withoutWebhook] = await Promise.all(
      wallets.map((wallet) => signIn(app, wallet)),
    );
    await prisma.user.update({
      where: { id: moderator.user.id },
      data: { role: 'moderator' },
    });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({
      where: {
        id: { in: [verified, unverified, moderator].map((s) => s.user.id) },
      },
    });
    await app.close();
    process.env = previous;
  });

  it('verifies an identity through Didit and keeps only its outcome', async () => {
    const api = apiClient(app, verified);
    const before = await api.get('/verification/me').expect(200);
    expect(before.body).toMatchObject({
      status: 'unverified',
      isAvailable: true,
      identityVerified: false,
    });

    const started = await api.post('/verification/start').expect(201);
    expect(started.body.url).toMatch(/^https:\/\/verify\.didit\.me\//);

    const body = {
      session_id: `session-${verified.user.id}`,
      status: 'Approved',
      webhook_type: 'status.updated',
    };
    const { signature, timestamp } = signedWebhook(body);
    // Anyone can call the address: without Didit's signature nothing changes
    await apiClient(app)
      .post('/verification/didit/webhook')
      .set('x-signature-v2', 'forged')
      .set('x-timestamp', timestamp)
      .send(body)
      .expect(401);
    await apiClient(app)
      .post('/verification/didit/webhook')
      .set('x-signature-v2', signature)
      .set('x-timestamp', timestamp)
      .send(body)
      .expect(200);

    const after = await api.get('/verification/me').expect(200);
    expect(after.body.status).toBe('verified');
    const me = await api.get('/auth/me').expect(200);
    expect(me.body).toMatchObject({
      identityVerified: true,
      identityStatus: 'verified',
      role: 'user',
    });
    await api.post('/verification/start').expect(409);
  });

  it('asks Didit for the outcome when its webhook does not arrive', async () => {
    const api = apiClient(app, withoutWebhook);
    const sessionId = `session-${withoutWebhook.user.id}`;
    await api.post('/verification/start').expect(201);

    // Back from Didit, with no webhook: the page asks, and the API asks Didit
    diditStatuses.set(sessionId, 'Approved');
    const after = await api.get('/verification/me').expect(200);
    expect(after.body.status).toBe('verified');
    expect(askedSessions).toContain(sessionId);

    // A final outcome is not asked about again
    const asked = askedSessions.length;
    await api.get('/verification/me').expect(200);
    expect(askedSessions).toHaveLength(asked);
  });

  it('gives Points for a confirmed rug only to verified reporters', async () => {
    const report = {
      chain: 'ethereum',
      tokenAddress: token.toUpperCase().replace('0X', '0x'),
      reason: 'liquidity_pulled',
    };
    await apiClient(app, verified)
      .post('/rug-reports')
      .send(report)
      .expect(201);
    await apiClient(app, unverified)
      .post('/rug-reports')
      .send({ ...report, details: 'The pool was emptied' })
      .expect(201);
    await apiClient(app, verified)
      .post('/rug-reports')
      .send(report)
      .expect(409);

    // Only moderators see and decide
    await apiClient(app, verified).get('/rug-reports/pending').expect(403);
    // Admins hold every privilege, moderation included
    await prisma.user.update({
      where: { id: withoutWebhook.user.id },
      data: { role: 'admin' },
    });
    await apiClient(app, withoutWebhook)
      .get('/rug-reports/pending')
      .expect(200);
    await prisma.user.update({
      where: { id: withoutWebhook.user.id },
      data: { role: 'user' },
    });
    const pending = await apiClient(app, moderator)
      .get('/rug-reports/pending')
      .expect(200);
    const reported = pending.body.find(
      (item: { tokenAddress: string }) => item.tokenAddress === token,
    );
    expect(reported.reports).toHaveLength(2);

    await apiClient(app, moderator)
      .post('/rug-reports/decisions')
      .send({ chain: 'ethereum', tokenAddress: token, decision: 'confirmed' })
      .expect(204);
    await apiClient(app, unverified)
      .post('/rug-reports')
      .send({ ...report, chain: 'ethereum' })
      .expect(409);

    const points = await apiClient(app, verified).get('/points/me').expect(200);
    expect(points.body).toMatchObject({
      seasonPoints: POINTS_FOR.rug_report_confirmed * VERIFIED_MULTIPLIER,
      isVerified: true,
    });
    const other = await apiClient(app, unverified)
      .get('/points/me')
      .expect(200);
    expect(other.body.seasonPoints).toBe(0);

    const mine = await apiClient(app, unverified)
      .get('/rug-reports/mine')
      .expect(200);
    expect(mine.body[0]).toMatchObject({
      status: 'confirmed',
      details: 'The pool was emptied',
    });
  });

  it('takes Points away for a false report', async () => {
    const other = `0x${'cd'.repeat(20)}`;
    await apiClient(app, unverified)
      .post('/rug-reports')
      .send({ chain: 'bsc', tokenAddress: other, reason: 'other' })
      .expect(201);
    await apiClient(app, moderator)
      .post('/rug-reports/decisions')
      .send({ chain: 'bsc', tokenAddress: other, decision: 'false_report' })
      .expect(204);
    const points = await apiClient(app, unverified)
      .get('/points/me')
      .expect(200);
    expect(points.body.seasonPoints).toBe(POINTS_FOR.false_rug_report);
  });

  it('counts the daily visit once a day and ranks the season', async () => {
    const api = apiClient(app, verified);
    await api.post('/points/daily-visit').expect(204);
    await api.post('/points/daily-visit').expect(204);
    const history = await api.get('/points/me/history').expect(200);
    expect(
      history.body.items.filter(
        (entry: { action: string }) => entry.action === 'daily_visit',
      ),
    ).toHaveLength(1);

    const board = await apiClient(app).get('/points/leaderboard').expect(200);
    const handles = board.body.entries.map(
      (entry: { user: { handle: string } }) => entry.user.handle,
    );
    expect(handles).toContain(verified.user.handle);
    // Nobody with Points below zero is ranked
    expect(handles).not.toContain(unverified.user.handle);
  });

  it('rejects what is not a token, and needs a session', async () => {
    await apiClient(app, verified)
      .post('/rug-reports')
      .send({ chain: 'solana', tokenAddress: 'nope', reason: 'other' })
      .expect(400);
    await apiClient(app)
      .post('/rug-reports')
      .send({ chain: 'bsc', tokenAddress: token, reason: 'other' })
      .expect(401);
  });
});
