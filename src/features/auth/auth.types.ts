import type { Request } from 'express';

export type AuthSubjectType = 'ADMIN' | 'CUSTOMER';

export interface AccessTokenClaims {
  sub: string;
  subjectType: AuthSubjectType;
  sid: string;
  iss: string;
  aud: string;
  iat: number;
  exp: number;
  jti: string;
}

export interface AuthenticatedPrincipal {
  subjectId: string;
  subjectType: AuthSubjectType;
  sessionId: string;
  permissions: ReadonlySet<string>;
  roleCodes?: readonly string[];
  rolePermissions?: ReadonlyMap<string, ReadonlySet<string>>;
  customerId?: string;
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthenticatedPrincipal;
  // Set only after the current request passes the live Admin session checks.
  // Never shared across requests or used to authenticate another request.
  adminProfile?: AdminProfile;
}

export interface AdminProfile {
  id: string;
  email: string;
  name: string;
  status: 'ACTIVE' | 'INACTIVE' | 'BLOCKED';
  lastLoginAt: string | null;
  createdAt: string;
  roles: { code: string; name: string }[];
  permissions: string[];
}

export interface RequestContext {
  ipAddress: string | null;
  userAgent: string | null;
  deviceInfo: string | null;
}

export interface TokenPair {
  accessToken: string;
  accessTokenExpiresInSeconds: number;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

export function requestContext(request: Request): RequestContext {
  // Express resolves trusted proxies into request.ip when the deployment
  // explicitly configures them; never trust a client-supplied forwarding header.
  const ipAddress = (request.ip ?? '').trim() || null;
  const rawAgent = request.headers['user-agent'];
  const userAgent = rawAgent?.slice(0, 500) ?? null;
  const rawDevice = request.headers['x-device-info'];
  const deviceInfo =
    (Array.isArray(rawDevice) ? rawDevice[0] : rawDevice)?.slice(0, 300) ??
    null;
  return { ipAddress, userAgent, deviceInfo };
}
