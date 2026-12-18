import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  DeleteUserRequest,
  DeleteUserRequestStatus,
} from 'src/tenant-db/entities/delete-user-request.entity';
import { User } from 'src/tenant-db/entities/user.entity';
import type { TenantRequestUser } from 'src/auth/tenant-jwt.strategy';
import { RequestAccountDeletionDto } from '../dto/user/request-account-deletion.dto';
import { ActivityLogService } from './activity-log.service';

@Injectable()
export class DeleteUserRequestService {
  constructor(private readonly activityLogService: ActivityLogService) {}

  private normalizePage(page?: number): number {
    const value = Number(page);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 1;
  }

  private normalizeLimit(limit?: number): number {
    const value = Number(limit);
    if (!Number.isFinite(value) || value <= 0) {
      return 10;
    }
    return Math.min(Math.floor(value), 100);
  }

  async requestDeletion(
    tenantDb: DataSource,
    actor: TenantRequestUser,
    dto: RequestAccountDeletionDto,
  ) {
    const userId = actor.userId?.trim();
    if (!userId) {
      throw new BadRequestException('Tenant user not found in request');
    }

    const userRepo = tenantDb.getRepository(User);
    const requestRepo = tenantDb.getRepository(DeleteUserRequest);

    const user = await userRepo.findOne({
      where: { id: userId },
      relations: ['role'],
    });
    if (!user || user.isDeleted) {
      throw new NotFoundException('User not found');
    }

    if (user.role?.code === 'SUPER_ADMIN') {
      throw new BadRequestException('Super admin account cannot request deletion');
    }

    const existingPending = await requestRepo.findOne({
      where: {
        userId: user.id,
        status: DeleteUserRequestStatus.PENDING,
      },
    });
    if (existingPending) {
      throw new ConflictException('A pending delete request already exists');
    }

    const created = await requestRepo.save(
      requestRepo.create({
        userId: user.id,
        reason: dto.reason?.trim() || null,
        status: DeleteUserRequestStatus.PENDING,
      }),
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.id,
      action: 'DELETE_USER_REQUEST_CREATED',
      description: `User ${user.email} requested account deletion`,
      metadata: {
        requestId: created.id,
        userId: user.id,
        reason: created.reason,
      },
    });

    return {
      message: 'Account deletion request submitted',
      request: created,
    };
  }

  async listRequests(
    tenantDb: DataSource,
    query: {
      page?: number;
      limit?: number;
      status?: DeleteUserRequestStatus;
    },
    actor: TenantRequestUser,
  ) {
    const page = this.normalizePage(query.page);
    const limit = this.normalizeLimit(query.limit);

    const qb = tenantDb
      .getRepository(DeleteUserRequest)
      .createQueryBuilder('request')
      .leftJoinAndSelect('request.user', 'user')
      .leftJoinAndSelect('user.role', 'role')
      .leftJoinAndSelect('request.processedBy', 'processedBy')
      .orderBy('request.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (query.status) {
      qb.andWhere('request.status = :status', { status: query.status });
    }

    const [result, total] = await qb.getManyAndCount();

    result.forEach((item) => {
      if (item.user) {
        delete (item.user as { password?: string }).password;
      }
      if (item.processedBy) {
        delete (item.processedBy as { password?: string }).password;
      }
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actor.userId,
      action: 'DELETE_USER_REQUEST_LISTED',
      description: 'Delete user requests listed',
      metadata: {
        total,
        page,
        limit,
        status: query.status ?? null,
      },
    });

    return {
      result,
      meta: { total, page, limit },
    };
  }

  async deleteRequest(
    tenantDb: DataSource,
    id: string,
    actor: TenantRequestUser,
  ) {
    const requestRepo = tenantDb.getRepository(DeleteUserRequest);
    const request = await requestRepo.findOne({
      where: { id },
      relations: ['user'],
    });

    if (!request) {
      throw new NotFoundException('Delete user request not found');
    }

    await requestRepo.remove(request);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actor.userId,
      action: 'DELETE_USER_REQUEST_DELETED',
      description: `Delete user request ${id} removed`,
      metadata: {
        requestId: id,
        userId: request.userId,
        status: request.status,
      },
    });

    return {
      message: 'Delete user request removed successfully',
    };
  }

  async deleteAccount(
    tenantDb: DataSource,
    userId: string,
    actor: TenantRequestUser,
  ) {
    const actorId = actor.userId?.trim();
    if (!actorId) {
      throw new BadRequestException('Tenant user not found in request');
    }

    if (actorId === userId) {
      throw new BadRequestException('You cannot delete your own account from this endpoint');
    }

    const userRepo = tenantDb.getRepository(User);
    const requestRepo = tenantDb.getRepository(DeleteUserRequest);

    const user = await userRepo.findOne({
      where: { id: userId, isDeleted: false },
      relations: ['role'],
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (user.role?.code === 'SUPER_ADMIN') {
      throw new BadRequestException('Super admin account cannot be deleted');
    }

    user.isDeleted = true;
    user.isActive = false;
    user.leavingDate = new Date();
    user.fcmToken = null;
    user.deviceId = null;
    await userRepo.save(user);

    const pendingRequests = await requestRepo.find({
      where: {
        userId: user.id,
        status: DeleteUserRequestStatus.PENDING,
      },
    });

    if (pendingRequests.length) {
      const now = new Date();
      for (const request of pendingRequests) {
        request.status = DeleteUserRequestStatus.APPROVED;
        request.processedById = actorId;
        request.processedAt = now;
      }
      await requestRepo.save(pendingRequests);
    }

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId,
      action: 'USER_ACCOUNT_DELETED',
      description: `User account ${user.email} soft-deleted`,
      metadata: {
        userId: user.id,
        email: user.email,
        approvedRequestCount: pendingRequests.length,
      },
    });

    return {
      message: 'User account deleted successfully',
      user: {
        id: user.id,
        email: user.email,
        isDeleted: user.isDeleted,
        isActive: user.isActive,
      },
    };
  }
}
