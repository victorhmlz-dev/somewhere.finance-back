import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  hashSignal,
  VERIFY_WORLD_ID_PROOF,
} from '../src/verification/world-id.js';
import { apiClient, signIn } from './session.js';
import { createEvmWallet } from './wallets.js';

// World ID proves a unique human, without saying who. World is a fake.
describe('World ID (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const previous = { ...process.env };
  // What the fake World API answers for each proof, by its marker
  const worldAnswers = new Map<string, string | null>();

  beforeAll(async () => {
    process.env.WORLD_ID_APP_ID = 'app_test';
    process.env.WORLD_ID_RP_ID = 'rp_test';
    process.env.WORLD_ID_SIGNING_KEY = randomBytes(32).toString('hex');
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(VERIFY_WORLD_ID_PROOF)
      .useValue(
        async (_config: unknown, result: Record<string, unknown>) =>
          worldAnswers.get(String(result.marker)) ?? null,
      )
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
    process.env = previous;
  });

  it('marks a unique human with World ID, bound to the account', async () => {
    const session = await signIn(app, createEvmWallet());
    const api = apiClient(app, session);

    const request = await api
      .post('/verification/world-id/request')
      .expect(200);
    expect(request.body).toMatchObject({
      appId: 'app_test',
      action: 'verify-human',
      signal: session.user.id,
      rpContext: { rp_id: 'rp_test' },
    });
    expect(request.body.rpContext.signature).toMatch(/^0x[0-9a-f]+$/);

    const proof = (marker: string, signal = session.user.id) => ({
      idkitResponse: {
        marker,
        action: 'verify-human',
        protocol_version: '4.0',
        nonce: request.body.rpContext.nonce,
        responses: [{ identifier: 'orb', signal_hash: hashSignal(signal) }],
      },
    });

    // A proof made for another account is refused before asking World
    await api
      .post('/verification/world-id')
      .send(proof('a', 'someone-else'))
      .expect(400);
    // World refuses it
    worldAnswers.set('refused', null);
    await api.post('/verification/world-id').send(proof('refused')).expect(400);

    const human = `nil_00${randomBytes(31).toString('hex')}`;
    worldAnswers.set('human', human);
    const verified = await api
      .post('/verification/world-id')
      .send(proof('human'))
      .expect(200);
    expect(verified.body).toMatchObject({
      worldId: { verified: true },
      humanVerified: true,
      // A human, not an identity
      identityVerified: false,
    });

    // The same human cannot verify a second account
    const other = await signIn(app, createEvmWallet());
    const otherRequest = await apiClient(app, other)
      .post('/verification/world-id/request')
      .expect(200);
    await apiClient(app, other)
      .post('/verification/world-id')
      .send({
        idkitResponse: {
          marker: 'human',
          protocol_version: '4.0',
          action: 'verify-human',
          nonce: otherRequest.body.rpContext.nonce,
          responses: [
            { identifier: 'orb', signal_hash: hashSignal(other.user.id) },
          ],
        },
      })
      .expect(409);
  });

  it('never marks a restricted account', async () => {
    const session = await signIn(app, createEvmWallet());
    await prisma.user.update({
      where: { id: session.user.id },
      data: { identityStatus: 'restricted' },
    });
    await apiClient(app, session)
      .post('/verification/world-id/request')
      .expect(409);
  });

  it('asks for a session', async () => {
    await apiClient(app).post('/verification/world-id/request').expect(401);
    await apiClient(app).post('/verification/world-id').send({}).expect(401);
  });
});
