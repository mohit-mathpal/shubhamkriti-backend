import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/auth.types.js';
import { Reflector } from '@nestjs/core';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/auth.decorators.js';
import { hasPricingPermission } from '../auth/pricing-access.js';

// Role codes come from the live database session, never from token claims or the client.
// Keep this restriction local to pricing; other modules retain their permission policies.
@Injectable()
export class AdminPricingGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const { auth } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (
      auth?.subjectType !== 'ADMIN' ||
      !auth.roleCodes?.some(
        (code) => code === 'SUPER_ADMIN' || code === 'ADMIN',
      )
    ) {
      throw new ForbiddenException('Pricing requires SUPER_ADMIN or ADMIN');
    }
    const requirements = this.reflector.getAllAndOverride<string[]>(
      REQUIRED_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    // A multi-role account cannot borrow a pricing grant from an unrelated role.
    if (
      !requirements?.length ||
      !requirements.every((permission) =>
        hasPricingPermission(auth, permission),
      )
    ) {
      throw new ForbiddenException(
        'Required pricing permission is missing from an authorized role',
      );
    }
    return true;
  }
}
