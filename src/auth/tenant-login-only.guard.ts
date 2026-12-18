import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Request } from 'express';

type TenantLoginRequest = Request & {
  user?: {
    userId?: string;
  };
};

/**
 * Ensures the request is from an authenticated tenant login session.
 * (Login vs business token split can be added later on the JWT payload.)
 */
@Injectable()
export class TenantLoginOnlyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<TenantLoginRequest>();
    if (!request.user?.userId) {
      throw new ForbiddenException('Tenant login required');
    }
    return true;
  }
}
