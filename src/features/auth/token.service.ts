import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { EnvironmentVariables } from '../../config/environment.validation.js';
import type { AccessTokenClaims, AuthSubjectType } from './auth.types.js';

@Injectable()
export class TokenService {
  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  createAccessToken(input: {
    subjectId: string;
    subjectType: AuthSubjectType;
    sessionId: string;
  }): string {
    const now = Math.floor(Date.now() / 1000);
    const claims: AccessTokenClaims = {
      sub: input.subjectId,
      subjectType: input.subjectType,
      sid: input.sessionId,
      iss: this.config.getOrThrow<string>('JWT_ISSUER'),
      aud: this.config.getOrThrow<string>('JWT_AUDIENCE'),
      iat: now,
      exp: now + this.config.getOrThrow<number>('ACCESS_TOKEN_TTL_SECONDS'),
      jti: randomUUID(),
    };
    const header = this.encode({ alg: 'HS256', typ: 'JWT' });
    const payload = this.encode(claims);
    const unsigned = `${header}.${payload}`;
    return `${unsigned}.${this.sign(unsigned)}`;
  }

  verifyAccessToken(token: string): AccessTokenClaims {
    const parts = token.split('.');
    if (parts.length !== 3) throw new UnauthorizedException('Invalid token');
    const [header, payload, signature] = parts as [string, string, string];
    const expected = Buffer.from(this.sign(`${header}.${payload}`));
    const actual = Buffer.from(signature);
    if (
      expected.length !== actual.length ||
      !timingSafeEqual(expected, actual)
    ) {
      throw new UnauthorizedException('Invalid token');
    }

    try {
      const decodedHeader = JSON.parse(
        Buffer.from(header, 'base64url').toString('utf8'),
      ) as { alg?: unknown; typ?: unknown };
      const claims = JSON.parse(
        Buffer.from(payload, 'base64url').toString('utf8'),
      ) as Partial<AccessTokenClaims>;
      const now = Math.floor(Date.now() / 1000);
      if (
        decodedHeader.alg !== 'HS256' ||
        decodedHeader.typ !== 'JWT' ||
        typeof claims.sub !== 'string' ||
        !['ADMIN', 'CUSTOMER'].includes(claims.subjectType ?? '') ||
        typeof claims.sid !== 'string' ||
        claims.iss !== this.config.getOrThrow<string>('JWT_ISSUER') ||
        claims.aud !== this.config.getOrThrow<string>('JWT_AUDIENCE') ||
        typeof claims.iat !== 'number' ||
        typeof claims.exp !== 'number' ||
        claims.exp <= now ||
        claims.iat > now + 30 ||
        typeof claims.jti !== 'string'
      ) {
        throw new Error('Invalid claims');
      }
      return claims as AccessTokenClaims;
    } catch {
      throw new UnauthorizedException('Invalid token');
    }
  }

  generateOpaqueToken(): string {
    return randomBytes(32).toString('base64url');
  }

  hashOpaqueToken(token: string): Uint8Array<ArrayBuffer> {
    const digest = createHmac(
      'sha256',
      this.config.getOrThrow<string>('AUTH_HASH_PEPPER'),
    )
      .update(token, 'utf8')
      .digest();
    return Uint8Array.from(digest);
  }

  hashRateLimitValue(value: string): Uint8Array<ArrayBuffer> {
    return this.hashOpaqueToken(`rate:${value}`);
  }

  private encode(value: unknown): string {
    return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  }

  private sign(value: string): string {
    return createHmac(
      'sha256',
      this.config.getOrThrow<string>('JWT_ACCESS_SECRET'),
    )
      .update(value, 'utf8')
      .digest('base64url');
  }
}
