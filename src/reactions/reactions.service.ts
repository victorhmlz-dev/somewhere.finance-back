import { Injectable } from '@nestjs/common';
import type { ReactionKind } from '../generated/prisma/enums.js';
import {
  addNotification,
  removeNotification,
} from '../notifications/notification-events.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Every reaction there is, in the order the front shows them. */
export const REACTION_KINDS = [
  'rocket',
  'fire',
  'gem',
  'eyes',
  'joy',
  'thumbs_down',
] as const satisfies readonly ReactionKind[];

/** How many reacted with one emoji, and whether the viewer is one of them. */
export interface ReactionCount {
  kind: ReactionKind;
  count: number;
  reacted: boolean;
}

/** What is reacted to: a post or a launch. */
export type ReactionTarget = { postId: string } | { launchId: string };

const targetField = (target: ReactionTarget) =>
  'postId' in target ? 'postId' : 'launchId';

const targetId = (target: ReactionTarget) =>
  'postId' in target ? target.postId : target.launchId;

/**
 * Emoji reactions: one per user and post or launch. Reacting with another
 * emoji replaces it; reacting again with the same one changes nothing.
 */
@Injectable()
export class ReactionsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Sets or removes the user's reaction. Setting another emoji replaces the
   * one they had. `ownerId` is the user who hears about it: the author of
   * the post or the creator of the launch, if they have a profile, and
   * their notification follows the change. Nothing happens when the
   * reaction was already as asked.
   */
  async set(
    userId: string,
    target: ReactionTarget,
    kind: ReactionKind,
    on: boolean,
    ownerId: string | null,
  ): Promise<void> {
    const eventOf = (reaction: ReactionKind) => ({
      recipientId: ownerId!,
      actorId: userId,
      type: 'reaction' as const,
      reaction,
      ...target,
    });
    await this.prisma.$transaction(async (tx) => {
      if (!on) {
        const { count } = await tx.reaction.deleteMany({
          where: { userId, kind, ...target },
        });
        if (count > 0 && ownerId) await removeNotification(tx, eventOf(kind));
        return;
      }

      const current = await tx.reaction.findFirst({
        where: { userId, ...target },
      });
      if (current?.kind === kind) return;
      if (current) {
        await tx.reaction.delete({ where: { id: current.id } });
        if (ownerId) await removeNotification(tx, eventOf(current.kind));
      }
      // The unique index keeps one even if two changes cross
      const { count } = await tx.reaction.createMany({
        data: [{ userId, kind, ...target }],
        skipDuplicates: true,
      });
      if (count > 0 && ownerId) await addNotification(tx, eventOf(kind));
    });
  }

  /**
   * The reactions of several posts, or of several launches, by id. Every
   * kind is listed, with zero when nobody used it.
   */
  async countsFor(
    field: 'postId' | 'launchId',
    ids: string[],
    viewerId?: string,
  ): Promise<Map<string, ReactionCount[]>> {
    const result = new Map<string, ReactionCount[]>();
    if (ids.length === 0) return result;

    const [groups, mine] = await Promise.all([
      this.prisma.reaction.groupBy({
        by: [field, 'kind'],
        where: { [field]: { in: ids } },
        _count: { _all: true },
      }),
      viewerId
        ? this.prisma.reaction.findMany({
            where: { userId: viewerId, [field]: { in: ids } },
            select: { postId: true, launchId: true, kind: true },
          })
        : Promise.resolve([]),
    ]);

    const counts = new Map<string, number>();
    for (const group of groups) {
      counts.set(`${group[field]}:${group.kind}`, group._count._all);
    }
    const reacted = new Set(
      mine.map((reaction) => `${reaction[field]}:${reaction.kind}`),
    );
    for (const id of ids) {
      result.set(
        id,
        REACTION_KINDS.map((kind) => ({
          kind,
          count: counts.get(`${id}:${kind}`) ?? 0,
          reacted: reacted.has(`${id}:${kind}`),
        })),
      );
    }
    return result;
  }

  /** The reactions of one post or launch. */
  async countsOf(
    target: ReactionTarget,
    viewerId?: string,
  ): Promise<ReactionCount[]> {
    const counts = await this.countsFor(
      targetField(target),
      [targetId(target)],
      viewerId,
    );
    return counts.get(targetId(target))!;
  }
}
