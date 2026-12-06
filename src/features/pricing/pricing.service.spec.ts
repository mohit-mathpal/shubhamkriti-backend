import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { PricingService } from './pricing.service.js';

describe('PricingService', () => {
  function subject(variant: unknown, rates: unknown[] = []) {
    const prisma = {
      productVariant: { findUnique: vi.fn().mockResolvedValue(variant) },
      $queryRaw: vi.fn().mockResolvedValue(rates),
    } as unknown as PrismaService;
    return { service: new PricingService(prisma), prisma };
  }

  it('returns the configured fixed selling price', async () => {
    const { service } = subject({
      pricing: {
        pricingMode: 'FIXED',
        fixedSellingPrice: new Prisma.Decimal('1234.567'),
      },
      priceComponents: [],
      product: { makingChargeRule: null },
    });
    await expect(service.calculateVariantPrice('variant')).resolves.toEqual({
      status: 'AVAILABLE',
      currency: 'INR',
      unitPrice: '1234.57',
      breakdown: {
        pricingMode: 'FIXED',
        fixedSellingPrice: '1234.57',
        metalRateId: null,
        metalRateAmount: null,
        metalRateBasisWeight: null,
        metalRateBasisUnit: null,
        metalValue: null,
        makingCharge: null,
        components: [],
      },
    });
  });

  it('calculates dynamic metal, making, component, and unit amounts', async () => {
    const { service } = subject(
      {
        netMetalWeight: new Prisma.Decimal('2'),
        weightUnit: 'GRAM',
        pricing: { pricingMode: 'DYNAMIC', fixedSellingPrice: null },
        priceComponents: [
          {
            id: 'component',
            componentType: 'STONE',
            name: 'Gemstone',
            amount: new Prisma.Decimal('100'),
          },
        ],
        product: {
          metalCategory: 'GOLD_18K',
          makingChargeRule: {
            method: 'PERCENTAGE_OF_METAL_VALUE',
            chargeValue: new Prisma.Decimal('10'),
          },
        },
      },
      [
        {
          id: '1f89e5e8-56cf-4f91-ab1a-c0e324a5765b',
          rateAmount: new Prisma.Decimal('6000'),
          basisWeight: new Prisma.Decimal('1'),
          basisUnit: 'GRAM',
        },
      ],
    );
    await expect(service.calculateVariantPrice('variant')).resolves.toEqual({
      status: 'AVAILABLE',
      currency: 'INR',
      unitPrice: '13300.00',
      breakdown: {
        pricingMode: 'DYNAMIC',
        fixedSellingPrice: null,
        metalRateId: '1f89e5e8-56cf-4f91-ab1a-c0e324a5765b',
        metalRateAmount: '6000.000000',
        metalRateBasisWeight: '1.000000',
        metalRateBasisUnit: 'GRAM',
        metalValue: '12000.00',
        makingCharge: '1200.00',
        components: [{ type: 'STONE', name: 'Gemstone', amount: '100.00' }],
      },
    });
  });

  it('requires inspection when a current metal rate is unavailable', async () => {
    const { service } = subject({
      netMetalWeight: new Prisma.Decimal('1'),
      weightUnit: 'GRAM',
      pricing: { pricingMode: 'DYNAMIC', fixedSellingPrice: null },
      priceComponents: [],
      product: {
        metalCategory: 'GOLD_18K',
        makingChargeRule: {
          method: 'FIXED_PER_PIECE',
          chargeValue: new Prisma.Decimal('0'),
        },
      },
    });
    await expect(service.calculateVariantPrice('variant')).resolves.toEqual({
      status: 'INSPECTION_REQUIRED',
      currency: 'INR',
      unitPrice: null,
      breakdown: null,
      reason: 'CURRENT_METAL_RATE_UNAVAILABLE',
    });
  });

  it('batches shared metal rates, and skips rate reads for fixed prices', async () => {
    const { service, prisma } = subject(null, [
      {
        id: 'gold',
        metalCategory: 'GOLD_18K',
        rateAmount: new Prisma.Decimal('500'),
        basisWeight: new Prisma.Decimal('1'),
        basisUnit: 'GRAM',
      },
    ]);
    const gold = {
      id: 'first',
      netMetalWeight: new Prisma.Decimal('2'),
      weightUnit: 'GRAM',
      pricing: { pricingMode: 'DYNAMIC', fixedSellingPrice: null },
      priceComponents: [],
      product: {
        metalCategory: 'GOLD_18K',
        makingChargeRule: {
          method: 'PER_GRAM',
          chargeValue: new Prisma.Decimal('2'),
        },
      },
    } as const;
    const first = { ...gold, priceComponents: [] };
    const fixed = {
      ...first,
      id: 'fixed',
      pricing: {
        pricingMode: 'FIXED' as const,
        fixedSellingPrice: new Prisma.Decimal('10.005'),
      },
    };
    const prices = await service.calculateProjectedVariantPrices(prisma, [
      first,
      { ...first, id: 'second' },
      {
        ...first,
        id: 'missing-rate',
        product: { ...gold.product, metalCategory: 'SILVER' },
      },
      { ...first, id: 'missing-configuration', pricing: null },
      fixed,
    ]);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.$queryRaw).toHaveBeenCalledWith(
      expect.objectContaining({ values: ['GOLD_18K', 'SILVER'] }),
    );
    expect(prices.get('first')).toEqual(prices.get('second'));
    expect(prices.get('first')?.unitPrice).toBe('1004.00');
    expect(prices.get('missing-rate')).toMatchObject({
      status: 'INSPECTION_REQUIRED',
      reason: 'CURRENT_METAL_RATE_UNAVAILABLE',
    });
    expect(prices.get('missing-configuration')).toMatchObject({
      status: 'INSPECTION_REQUIRED',
      reason: 'PRICING_CONFIGURATION_UNAVAILABLE',
    });
    expect(prices.get('fixed')?.unitPrice).toBe('10.01');
    vi.mocked(prisma.$queryRaw).mockClear();
    await service.calculateProjectedVariantPrices(prisma, [fixed]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});
