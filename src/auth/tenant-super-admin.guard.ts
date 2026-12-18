import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Request } from 'express';
import { DataSource } from 'typeorm';
import { User } from 'src/tenant-db/entities/user.entity';

type TenantSuperAdminRequest = Request & {
  user?: {
    userId?: string;
    role?: string;
  };
  tenantDb?: DataSource;
};

@Injectable()
export class TenantSuperAdminGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<TenantSuperAdminRequest>();
    const user = request.user;
    const tenantDb = request.tenantDb;

    if (!user?.userId) {
      throw new ForbiddenException('Tenant user not found in request');
    }

    if (!tenantDb) {
      throw new ForbiddenException('Tenant database connection missing');
    }

    if (user.role === 'SUPER_ADMIN') {
      return true;
    }

    const tenantUser = await tenantDb.getRepository(User).findOne({
      where: { id: user.userId, isDeleted: false },
      relations: ['role'],
    });

    if (tenantUser?.role?.code !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Super admin access required');
    }

    return true;
  }
}
