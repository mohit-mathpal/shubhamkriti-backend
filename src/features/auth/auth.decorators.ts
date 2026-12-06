import {
  createParamDecorator,
  SetMetadata,
  type ExecutionContext,
} from '@nestjs/common';
import type {
  AuthenticatedPrincipal,
  AuthenticatedRequest,
} from './auth.types.js';

export const PUBLIC_ROUTE_KEY = 'auth:public';
export const REQUIRED_PERMISSIONS_KEY = 'auth:permissions';

export const Public = () => SetMetadata(PUBLIC_ROUTE_KEY, true);

export const RequirePermissions = (...permissions: string[]) =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions);

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedPrincipal => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request.auth) {
      throw new Error('Authenticated principal is unavailable');
    }
    return request.auth;
  },
);
