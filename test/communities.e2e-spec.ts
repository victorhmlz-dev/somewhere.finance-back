import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { apiClient, signIn, type TestSession } from './session.js';
import { createEvmWallet } from './wallets.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const randomAddress = () => `0x${randomBytes(20).toString('hex')}`;

// Communities, free and official, and project teams. Needs the database from
// `npm run db:up`.
describe('Communities (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let owner: TestSession;
  let member: TestSession;
  let outsider: TestSession;
  let teammate: TestSession;
  let admin: TestSession;
  // Unique per run: slugs and handles must not clash with earlier runs
  const tag = randomBytes(3).toString('hex');

  const verify = (session: TestSession) =>
    prisma.user.update({
      where: { id: session.user.id },
      data: { identityStatus: 'verified' },
    });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    [owner, member, outsider, teammate, admin] = await Promise.all(
      Array.from({ length: 5 }, () => signIn(app, createEvmWallet())),
    );
    await prisma.user.update({
      where: { id: admin.user.id },
      data: { role: 'admin' },
    });
  });

  afterAll(async () => {
    await prisma.community.deleteMany({
      where: { slug: { startsWith: `t${tag}` } },
    });
    await app.close();
  });

  it('is created only by a verified identity, and shows who its members are', async () => {
    const slug = `t${tag}-free`;
    const body = { slug, name: 'Free talk', joinPolicy: 'open' };
    await apiClient(app, owner).post('/communities').send(body).expect(403);

    await verify(owner);
    const created = await apiClient(app, owner)
      .post('/communities')
      .send({ ...body, slug: slug.toUpperCase() })
      .expect(201);
    expect(created.body).toMatchObject({
      slug,
      official: false,
      composition: { members: 1, identityVerified: 1, identityPercent: 100 },
      viewer: { status: 'active', role: 'owner', canModerate: true },
    });
    expect(created.body.team.members).toHaveLength(1);
    await apiClient(app, owner).post('/communities').send(body).expect(409);

    // A member who is no verified person lowers the share
    await apiClient(app, member)
      .post(`/communities/${slug}/membership`)
      .expect(200, { status: 'active' });
    const page = await apiClient(app).get(`/communities/${slug}`).expect(200);
    expect(page.body.composition).toMatchObject({
      members: 2,
      identityVerified: 1,
      identityPercent: 50,
      humanPercent: 50,
    });
    expect(page.body.viewer).toBeNull();

    const listed = await apiClient(app, member)
      .get('/communities')
      .query({ q: `t${tag}-fr` })
      .expect(200);
    expect(listed.body.items).toEqual([
      expect.objectContaining({
        slug,
        membersCount: 2,
        identityPercent: 50,
        viewerStatus: 'active',
      }),
    ]);
    // The owner cannot leave
    await apiClient(app, owner)
      .delete(`/communities/${slug}/membership`)
      .expect(409);
  });

  it('keeps its posts to its members: there, and in their network feed', async () => {
    const slug = `t${tag}-free`;
    const { body: community } = await apiClient(app)
      .get(`/communities/${slug}`)
      .expect(200);

    await apiClient(app, outsider)
      .post('/posts')
      .send({ text: 'Not a member', communityId: community.id })
      .expect(403);
    const { body: post } = await apiClient(app, member)
      .post('/posts')
      .send({ text: `Inside ${tag}`, communityId: community.id })
      .expect(201);
    expect(post.community).toEqual({
      id: community.id,
      slug,
      name: 'Free talk',
    });

    // Only members reply, and a reply stays in the community
    await apiClient(app, outsider)
      .post('/posts')
      .send({ text: 'Reply', replyToId: post.id })
      .expect(403);
    const { body: reply } = await apiClient(app, owner)
      .post('/posts')
      .send({ text: 'Welcome', replyToId: post.id })
      .expect(201);
    expect(reply.community.slug).toBe(slug);

    const listed = await apiClient(app)
      .get(`/communities/${slug}/posts`)
      .expect(200);
    expect(listed.body.items.map((item: { id: string }) => item.id)).toEqual([
      post.id,
    ]);

    const discover = await apiClient(app)
      .get('/feed/discover')
      .query({ limit: 50 })
      .expect(200);
    expect(
      discover.body.items.some(
        (item: { post: { id: string } }) => item.post.id === post.id,
      ),
    ).toBe(false);

    // The owner follows nobody, and still sees it: they are a member
    const network = await apiClient(app, owner)
      .get('/feed/network')
      .expect(200);
    expect(network.body.items[0].post.id).toBe(post.id);
    const outside = await apiClient(app, outsider)
      .get('/feed/network')
      .expect(200);
    expect(outside.body.items).toEqual([]);
  });

  it('lets its moderators remove posts and members, with a trail', async () => {
    const slug = `t${tag}-free`;
    const { body: community } = await apiClient(app)
      .get(`/communities/${slug}`)
      .expect(200);
    const { body: post } = await apiClient(app, member)
      .post('/posts')
      .send({ text: 'Spam', communityId: community.id })
      .expect(201);

    // Someone outside cannot, the owner can
    await apiClient(app, outsider).delete(`/posts/${post.id}`).expect(403);
    await apiClient(app, owner).delete(`/posts/${post.id}`).expect(204);
    await apiClient(app).get(`/posts/${post.id}`).expect(404);

    // A moderator chosen by the owner bans, but not another moderator
    await apiClient(app, outsider)
      .post(`/communities/${slug}/membership`)
      .expect(200);
    await apiClient(app, owner)
      .put(`/communities/${slug}/members/${outsider.user.handle}/role`)
      .send({ role: 'moderator' })
      .expect(204);
    await apiClient(app, member)
      .put(`/communities/${slug}/bans/${outsider.user.handle}`)
      .expect(403);
    await apiClient(app, outsider)
      .put(`/communities/${slug}/bans/${owner.user.handle}`)
      .expect(403);
    await apiClient(app, outsider)
      .put(`/communities/${slug}/bans/${member.user.handle}`)
      .expect(204);

    await apiClient(app, member)
      .post(`/communities/${slug}/membership`)
      .expect(403);
    const after = await apiClient(app, owner)
      .get(`/communities/${slug}`)
      .expect(200);
    expect(after.body.composition.members).toBe(2);
    const banned = await apiClient(app, owner)
      .get(`/communities/${slug}/members`)
      .query({ status: 'banned' })
      .expect(200);
    expect(banned.body.items.map((u: { handle: string }) => u.handle)).toEqual([
      member.user.handle,
    ]);
    await apiClient(app)
      .get(`/communities/${slug}/members`)
      .query({ status: 'banned' })
      .expect(403);

    const trail = await prisma.auditLog.findMany({
      where: { targetUserId: { in: [member.user.id, outsider.user.id] } },
      orderBy: { createdAt: 'asc' },
    });
    expect(trail.map((entry) => [entry.action, entry.actorId])).toEqual([
      ['post.removed', owner.user.id],
      ['community.moderator_added', owner.user.id],
      ['community.member_banned', outsider.user.id],
    ]);

    // Lifted, they can come back
    await apiClient(app, owner)
      .delete(`/communities/${slug}/bans/${member.user.handle}`)
      .expect(204);
    await apiClient(app, member)
      .post(`/communities/${slug}/membership`)
      .expect(200, { status: 'active' });
  });

  it('waits for approval when the owner asks for it', async () => {
    const slug = `t${tag}-closed`;
    await apiClient(app, owner)
      .post('/communities')
      .send({ slug, name: 'Closed', joinPolicy: 'approval' })
      .expect(201);
    await apiClient(app, member)
      .post(`/communities/${slug}/membership`)
      .expect(200, { status: 'pending' });
    await apiClient(app, outsider)
      .post(`/communities/${slug}/membership`)
      .expect(200, { status: 'pending' });

    const { body: page } = await apiClient(app, owner)
      .get(`/communities/${slug}`)
      .expect(200);
    expect(page.viewer.pendingRequests).toBe(2);
    expect(page.composition.members).toBe(1);
    await apiClient(app, member)
      .get(`/communities/${slug}/members`)
      .query({ status: 'pending' })
      .expect(403);

    // A pending member cannot post yet
    await apiClient(app, member)
      .post('/posts')
      .send({ text: 'Early', communityId: page.id })
      .expect(403);
    await apiClient(app, owner)
      .put(`/communities/${slug}/requests/${member.user.handle}`)
      .send({ approve: true })
      .expect(204);
    await apiClient(app, member)
      .post('/posts')
      .send({ text: 'In', communityId: page.id })
      .expect(201);

    // Opening it lets in everyone waiting
    const opened = await apiClient(app, owner)
      .patch(`/communities/${slug}`)
      .send({ joinPolicy: 'open', description: 'Now open' })
      .expect(200);
    expect(opened.body).toMatchObject({
      joinPolicy: 'open',
      description: 'Now open',
      composition: { members: 3 },
      viewer: { pendingRequests: 0 },
    });
    await apiClient(app, member)
      .patch(`/communities/${slug}`)
      .send({ name: 'Mine' })
      .expect(403);
  });

  it('is official for a project, run by its team, which carries its lowest Dev Score', async () => {
    const project = await prisma.project.create({
      data: {
        ownerId: owner.user.id,
        chain: 'ethereum',
        tokenAddress: randomAddress(),
        creatorAddress: randomAddress(),
        name: 'Rocket',
        symbol: 'RKT',
      },
    });
    const slug = `t${tag}-rocket`;
    // Only the owner of the project makes its community
    await verify(member);
    await apiClient(app, member)
      .post('/communities')
      .send({ slug, name: 'Rocket', projectId: project.id })
      .expect(404);
    const { body: official } = await apiClient(app, owner)
      .post('/communities')
      .send({ slug, name: 'Rocket', projectId: project.id })
      .expect(201);
    expect(official).toMatchObject({
      official: true,
      project: { id: project.id, symbol: 'RKT' },
    });
    await apiClient(app, owner)
      .post('/communities')
      .send({ slug: `${slug}2`, name: 'Again', projectId: project.id })
      .expect(409);

    // The team: only verified identities, who accept
    const invite = (handle: string, status: number) =>
      apiClient(app, owner)
        .post(`/projects/${project.id}/team`)
        .send({ handle: `@${handle}`, title: 'Developer' })
        .expect(status);
    await invite(teammate.user.handle, 409);
    await verify(teammate);
    await invite(teammate.user.handle, 204);
    await invite(teammate.user.handle, 409);
    await apiClient(app, outsider)
      .post(`/projects/${project.id}/team`)
      .send({ handle: member.user.handle })
      .expect(403);

    const invitations = await apiClient(app, teammate)
      .get('/projects/invitations')
      .expect(200);
    expect(invitations.body.items).toEqual([
      expect.objectContaining({
        projectId: project.id,
        symbol: 'RKT',
        title: 'Developer',
        owner: expect.objectContaining({ handle: owner.user.handle }),
      }),
    ]);
    await apiClient(app, teammate)
      .put(`/projects/${project.id}/team/invitation`)
      .send({ accept: true })
      .expect(204);

    // A teammate with two rugs weighs on the whole project
    const teammateWallet = await prisma.wallet.findFirstOrThrow({
      where: { userId: teammate.user.id },
    });
    for (let i = 0; i < 2; i += 1) {
      await prisma.tokenLaunch.create({
        data: {
          chain: 'ethereum',
          tokenAddress: randomAddress(),
          creatorAddress: teammateWallet.address,
          launchedAt: new Date(Date.now() - 40 * DAY_MS),
          observedFromLaunch: true,
          peakLiquidityUsd: 50_000,
          liquidityUsd: 100,
          liquidityPulledAt: new Date(Date.now() - 39 * DAY_MS),
        },
      });
    }
    const { body: page } = await apiClient(app, teammate)
      .get(`/communities/${slug}`)
      .expect(200);
    expect(page.viewer).toMatchObject({ role: 'moderator', status: 'active' });
    expect(page.team.members.map((m: { handle: string }) => m.handle)).toEqual([
      owner.user.handle,
      teammate.user.handle,
    ]);
    const mate = page.team.members[1];
    expect(mate).toMatchObject({ title: 'Developer', rugs: 2 });
    expect(page.team).toMatchObject({
      identityVerified: 2,
      lowestScore: mate.devScore.score,
      lowestLevel: mate.devScore.level,
      rugs: 2,
    });
    expect(mate.devScore.score).not.toBeNull();

    const identity = await apiClient(app)
      .get(`/users/${teammate.user.handle}/identity`)
      .expect(200);
    expect(identity.body.teams).toEqual([
      expect.objectContaining({ projectId: project.id, title: 'Developer' }),
    ]);

    // The team moderates; its members change only with the team
    await apiClient(app, owner)
      .put(`/communities/${slug}/members/${teammate.user.handle}/role`)
      .send({ role: 'member' })
      .expect(409);
    await apiClient(app, owner)
      .delete(`/projects/${project.id}/team/${teammate.user.handle}`)
      .expect(204);
    const after = await apiClient(app, teammate)
      .get(`/communities/${slug}`)
      .expect(200);
    expect(after.body.viewer).toMatchObject({
      role: 'member',
      status: 'active',
    });

    // Unclaimed, the community stays, no longer official
    await apiClient(app, owner).delete(`/projects/${project.id}`).expect(204);
    const unclaimed = await apiClient(app)
      .get(`/communities/${slug}`)
      .expect(200);
    expect(unclaimed.body).toMatchObject({ official: false, project: null });
  });

  it('lets an admin moderate any community and remove any post', async () => {
    const slug = `t${tag}-free`;
    const { body: page } = await apiClient(app, admin)
      .get(`/communities/${slug}`)
      .expect(200);
    expect(page.viewer).toMatchObject({ status: null, canModerate: true });
    await apiClient(app, admin)
      .get(`/communities/${slug}/members`)
      .query({ status: 'pending' })
      .expect(200);

    const { body: post } = await apiClient(app, outsider)
      .post('/posts')
      .send({ text: 'Outside any community' })
      .expect(201);
    await apiClient(app, member).delete(`/posts/${post.id}`).expect(403);
    await apiClient(app, admin).delete(`/posts/${post.id}`).expect(204);
  });
});
