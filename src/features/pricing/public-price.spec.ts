import { publicPrice } from './public-price.js';
import type { VariantPriceResult } from './pricing.service.js';

describe('public pricing allowlist', () => {
  it('preserves the exact engine price while excluding all internal and unknown properties', () => {
    const internal = {
      status: 'AVAILABLE' as const,
      currency: 'INR' as const,
      unitPrice: '1234.57',
      breakdown: {
        metalRateId: 'private',
        makingCharge: '20',
        components: [{ name: 'Internal', amount: '4' }],
      },
      reason: 'private',
      metadata: { debug: true },
      configuration: { fixedSellingPrice: '1234.5678' },
    };
    expect(publicPrice(internal)).toEqual({
      status: 'AVAILABLE',
      currency: 'INR',
      unitPrice: '1234.57',
    });
    expect(internal.breakdown.metalRateId).toBe('private');
  });
  it.each([
    'CURRENT_METAL_RATE_UNAVAILABLE',
    'PRICING_CONFIGURATION_UNAVAILABLE',
  ] as const)('replaces %s with a customer message', (reason) => {
    const result = publicPrice({
      status: 'INSPECTION_REQUIRED',
      currency: 'INR',
      unitPrice: null,
      breakdown: null,
      reason,
    } as VariantPriceResult);
    expect(result).toEqual({
      status: 'INSPECTION_REQUIRED',
      currency: 'INR',
      unitPrice: null,
      message: 'Price confirmation is required.',
    });
    expect(result).not.toHaveProperty('reason');
    expect(result).not.toHaveProperty('breakdown');
  });
  it('represents withdrawal without a current price', () => {
    expect(publicPrice(null)).toEqual({
      status: 'UNAVAILABLE',
      currency: 'INR',
      unitPrice: null,
    });
  });
});
