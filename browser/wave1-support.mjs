import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
export const password = 'Customer-Test-Password-42!';
export const address = { recipientName: 'Wave Customer', recipientPhone: '+919876543210', addressLine1: '12 Heritage Lane', locality: 'Civil Lines', city: 'Jaipur', state: 'Rajasthan', postalCode: '302001', countryCode: 'IN' };
export async function call(f, route, { method = 'GET', data, pair, headers = {} } = {}) {
  if (f.renewTokens && pair?.refreshToken) {
    const claims = JSON.parse(Buffer.from(pair.accessToken.split('.')[1], 'base64url').toString());
    if (claims.exp * 1000 < Date.now() + 15000) {
      const response = await fetch(f.api + `/${claims.subjectType === 'ADMIN' ? 'admin' : 'customer'}/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: pair.refreshToken }) });
      if (response.ok) Object.assign(pair, await response.json());
    }
  }
  return fetch(f.api + route, { method, headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...(pair ? { authorization: `Bearer ${pair.accessToken}` } : {}), ...headers }, body: data ? JSON.stringify(data) : undefined });
}
export async function good(f, route, options) { const result = await call(f, route, options); assert.ok(result.ok, `${options?.method ?? 'GET'} ${route.split('?')[0]} returned ${result.status}`); return result.status === 204 ? undefined : result.json(); }
export async function register(f, suffix = randomUUID()) { const email = `${suffix}@wave1.test`; const pair = await good(f, '/customer/auth/register-password', { method: 'POST', data: { firstName: 'Wave', lastName: 'Customer', email, phoneNumber: '+919876543210', password } }); const me = await good(f, '/customer/auth/me', { pair }); return { email, pair, me }; }
export async function staff(f) { return good(f, '/admin/auth/login', { method: 'POST', data: { email: f.user.email, password: f.password } }); }
export async function product(f, pair) {
  return good(f, '/admin/catalogue/products', {
    pair,
    method: 'POST',
    data: {
      categoryId: f.category.id,
      jewelleryGroupIds: [f.jewelleryGroup.id],
      name: 'Wave Identity Ring',
      slug: `wave-${randomUUID()}`,
      description: 'Disposable integration fixture',
      metalCategory: 'SILVER',
      fulfilmentType: 'MADE_TO_ORDER',
      status: 'ACTIVE',
      initialVariant: {
        sku: `WAVE-${randomUUID()}`,
        netMetalWeight: '2',
        weightUnit: 'GRAM',
        pricing: { pricingMode: 'FIXED', fixedSellingPrice: '1234.50' },
      },
      makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '0' },
    },
  });
}
export async function guestOrder(f, product, email = 'guest@wave1.test', home = true) {
  const guest = await good(f, '/carts/guest', { method: 'POST' });
  const token = guest.guestToken;
  assert.equal(typeof token, 'string');
  const headers = { 'x-cart-token': token };
  await good(f, '/cart/items', { method: 'POST', headers, data: { variantId: product.variants[0].id, quantity: 2 } });
  const data = { fulfilmentMethod: home ? 'HOME_DELIVERY' : 'SHOWROOM_PICKUP', contact: { recipientName: 'Wave Customer', phone: '+919876543210', email }, ...(home ? { deliveryAddress: { addressLine1: address.addressLine1, locality: address.locality, city: address.city, state: address.state, postalCode: address.postalCode, countryCode: address.countryCode } } : {}) };
  const preview = await good(f, '/checkout/preview', { method: 'POST', headers, data });
  const order = await good(f, '/checkout/confirm', { method: 'POST', headers: { ...headers, 'idempotency-key': randomUUID() }, data: { ...data, priceAcknowledgementToken: preview.priceAcknowledgement.token } });
  return { order, token };
}
