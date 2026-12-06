import { CartTokenService } from './cart-token.service.js';

describe('CartTokenService', () => {
  const service = new CartTokenService();

  it('generates opaque 256-bit base64url tokens', () => {
    const tokens = new Set(
      Array.from({ length: 100 }, () => service.generate()),
    );
    expect(tokens.size).toBe(100);
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    }
  });

  it('hashes and verifies a token without storing the raw value', () => {
    const token = service.generate();
    const hash = service.hash(token)!;
    expect(Buffer.from(hash).toString('utf8')).not.toContain(token);
    expect(service.verify(token, hash)).toBe(true);
    expect(service.verify(service.generate(), hash)).toBe(false);
  });

  it('rejects malformed token input consistently', () => {
    expect(service.hash('short')).toBeNull();
    expect(service.verify('short', new Uint8Array(32))).toBe(false);
  });
});
