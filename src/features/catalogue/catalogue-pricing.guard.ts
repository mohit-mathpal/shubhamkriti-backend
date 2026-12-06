import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type {
  AuthenticatedPrincipal,
  AuthenticatedRequest,
} from '../auth/auth.types.js';
import { requirePricingPermission } from '../auth/pricing-access.js';
import { PERMISSIONS } from '../auth/rbac.constants.js';

type Operation = 'create' | 'update';
const KEY = 'catalogue.pricingOperation';
export const CataloguePricing = (operation: Operation) =>
  SetMetadata(KEY, operation);

// Also catch unsupported nested pricing attempts before DTO validation, so a
// forbidden field is an authorization error, even when null or malformed.
const pricingFields = new Set([
  'pricing',
  'initialVariant',
  'makingChargeRule',
  'priceComponents',
  'components',
  'stones',
  'catalogueStone',
  'diamond',
  'pricingMode',
  'fixedSellingPrice',
  'currencyCode',
  'method',
  'chargeValue',
  'componentType',
  'amount',
  'stoneType',
  'totalStoneWeight',
  'metalCategory',
  'netMetalWeight',
  'weightUnit',
]);
function containsPricing(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(
    ([key, child]) => pricingFields.has(key) || containsPricing(child),
  );
}

export function authorizeCataloguePricing(
  operation: Operation,
  input: unknown,
  actor: AuthenticatedPrincipal | undefined,
): void {
  if (operation === 'create' || containsPricing(input))
    requirePricingPermission(actor, PERMISSIONS.PRICING_UPDATE);
}

@Injectable()
export class CataloguePricingGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const operation = this.reflector.get<Operation>(KEY, context.getHandler());
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (
      operation ||
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)
    )
      authorizeCataloguePricing(
        operation ?? 'update',
        request.body,
        request.auth,
      );
    return true;
  }
}
