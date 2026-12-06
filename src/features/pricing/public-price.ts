import type { VariantPriceResult } from './pricing.service.js';

/** Explicit public allowlist; never spread a pricing-engine result into a response. */
export interface PublicPrice {
  status: 'AVAILABLE' | 'INSPECTION_REQUIRED' | 'UNAVAILABLE';
  currency: 'INR';
  unitPrice: string | null;
  message?: string;
}

export function publicPrice(
  result: Pick<VariantPriceResult, 'status' | 'currency' | 'unitPrice'> | null,
): PublicPrice {
  if (!result) {
    return { status: 'UNAVAILABLE', currency: 'INR', unitPrice: null };
  }
  return {
    status: result.status,
    currency: result.currency,
    unitPrice: result.unitPrice,
    ...(result.status === 'INSPECTION_REQUIRED'
      ? { message: 'Price confirmation is required.' }
      : {}),
  };
}
