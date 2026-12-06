import { Injectable } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

@Injectable()
export class CartTokenService {
  generate(): string {
    return randomBytes(TOKEN_BYTES).toString('base64url');
  }

  hash(token: string): Uint8Array | null {
    if (!TOKEN_PATTERN.test(token)) {
      return null;
    }
    return createHash('sha256').update(token, 'utf8').digest();
  }

  verify(token: string, expectedHash: Uint8Array): boolean {
    const actualHash = this.hash(token);
    return (
      actualHash !== null &&
      actualHash.byteLength === expectedHash.byteLength &&
      timingSafeEqual(actualHash, expectedHash)
    );
  }
}
