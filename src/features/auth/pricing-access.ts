import { ForbiddenException } from '@nestjs/common';
import type { AuthenticatedPrincipal } from './auth.types.js';

// Principals are populated by AccessGuardService from the current database session.
// A grant on another assigned role must never supply pricing access.
export function hasPricingPermission(
  actor: AuthenticatedPrincipal | undefined,
  permission: string,
): boolean {
  return (
    actor?.subjectType === 'ADMIN' &&
    !!actor.roleCodes?.some(
      (role) =>
        (role === 'SUPER_ADMIN' || role === 'ADMIN') &&
        actor.rolePermissions?.get(role)?.has(permission),
    )
  );
}

export function requirePricingPermission(
  actor: AuthenticatedPrincipal | undefined,
  permission: string,
): void {
  if (!hasPricingPermission(actor, permission))
    throw new ForbiddenException(
      'Pricing requires SUPER_ADMIN or ADMIN with the required pricing permission',
    );
}
