import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { apiClient, signIn, type TestSession } from './session.js';
import { createEvmWallet } from './wallets.js';

// The Somewhere badge: granted by hand by an admin, only to a verified
// identity, with a trail of every change. Needs the database from `npm run db:up`.
describe('Somewhere badge (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: TestSession;
  let person: TestSession;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    [admin, person] = await Promise.all(
      [createEvmWallet(), createEvmWallet()].map((wallet) =>
        signIn(app, wallet),
      ),
    );
    await prisma.user.update({
      where: { id: admin.user.id },
      data: { role: 'admin' },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  const setBadge = (session: TestSession, verified: boolean, status: number) =>
    apiClient(app, session)
      .put(`/admin/users/${person.user.handle}/badge`)
      .send({ verified, reason: 'Official team of a project' })
      .expect(status);

  it('is granted only by an admin, only to a verified identity, and leaves a trail', async () => {
    // Not an admin
    await setBadge(person, true, 403);
    // Not a verified identity yet
    await setBadge(admin, true, 409);

    await prisma.user.update({
      where: { id: person.user.id },
      data: { identityStatus: 'verified' },
    });
    await setBadge(admin, true, 200);

    const profile = await apiClient(app)
      .get(`/users/${person.user.handle}`)
      .expect(200);
    expect(profile.body).toMatchObject({
      verified: true,
      identityVerified: true,
      worldIdVerified: false,
    });

    await setBadge(admin, false, 200);
    const trail = await prisma.auditLog.findMany({
      where: { targetUserId: person.user.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(trail.map((entry) => [entry.action, entry.actorId])).toEqual([
      ['badge.granted', admin.user.id],
      ['badge.removed', admin.user.id],
    ]);
    expect(trail[0].details).toEqual({ reason: 'Official team of a project' });
  });

  it('shows the badge only while the identity stands, and each badge on its own', async () => {
    await prisma.user.update({
      where: { id: person.user.id },
      data: {
        verified: true,
        identityStatus: 'restricted',
        worldIdNullifier: `nil_${'ab'.repeat(32)}${Date.now()}`.slice(0, 68),
      },
    });
    const restricted = await apiClient(app)
      .get(`/users/${person.user.handle}`)
      .expect(200);
    expect(restricted.body).toMatchObject({
      verified: false,
      identityVerified: false,
      worldIdVerified: false,
    });

    await prisma.user.update({
      where: { id: person.user.id },
      data: { identityStatus: 'verified' },
    });
    const both = await apiClient(app)
      .get(`/users/${person.user.handle}/identity`)
      .expect(200);
    expect(both.body).toMatchObject({
      verified: true,
      identityVerified: true,
      worldIdVerified: true,
      humanVerified: true,
    });
    await prisma.user.update({
      where: { id: person.user.id },
      data: { worldIdNullifier: null, verified: false },
    });
  });

  it('is only for signed-in users', async () => {
    await apiClient(app)
      .put(`/admin/users/${person.user.handle}/badge`)
      .send({ verified: true })
      .expect(401);
  });
});
