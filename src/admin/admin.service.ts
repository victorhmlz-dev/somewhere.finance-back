import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { isIdentityVerified } from '../users/identity-level.js';

/**
 * What only Somewhere's admins do. Every change leaves its trail in the
 * audit log, in the same transaction, so none goes unrecorded.
 */
@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Grants or removes the Somewhere badge. Only to a verified identity:
   * Somewhere vouches for a person it knows exists.
   */
  async setBadge(
    adminId: string,
    handle: string,
    verified: boolean,
    reason?: string,
  ): Promise<{ handle: string; verified: boolean }> {
    await this.assertAdmin(adminId);
    const user = await this.prisma.user.findUnique({
      where: { handle: handle.toLowerCase() },
      select: {
        id: true,
        handle: true,
        verified: true,
        identityStatus: true,
        worldIdNullifier: true,
      },
    });
    if (!user) throw new NotFoundException('User not found');
    if (verified && !isIdentityVerified(user)) {
      throw new ConflictException(
        'Only a verified identity can get the Somewhere badge',
      );
    }
    if (user.verified !== verified) {
      await this.prisma.$transaction([
        this.prisma.user.update({
          where: { id: user.id },
          data: { verified },
        }),
        this.prisma.auditLog.create({
          data: {
            actorId: adminId,
            action: verified ? 'badge.granted' : 'badge.removed',
            targetUserId: user.id,
            details: reason ? { reason } : undefined,
          },
        }),
      ]);
    }
    return { handle: user.handle, verified };
  }

  private async assertAdmin(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    if (user?.role !== 'admin') {
      throw new ForbiddenException('Only admins can do this');
    }
  }
}
