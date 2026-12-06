import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../auth/audit.service.js';
import type { AuthenticatedPrincipal } from '../auth/auth.types.js';
import { PricingService } from '../pricing/pricing.service.js';
import { AdminPricingService } from './admin-pricing.service.js';
import type { ConfigurePricingDto } from './admin-pricing.dto.js';

describe('Admin pricing configuration', () => {
  const actor: AuthenticatedPrincipal = {
    subjectId: 'admin',
    subjectType: 'ADMIN',
    sessionId: 'session',
    permissions: new Set(['pricing.update']),
    roleCodes: ['ADMIN'],
    rolePermissions: new Map([['ADMIN', new Set(['pricing.update'])]]),
  };
  const variant = {
    id: 'variant',
    productId: 'product',
    netMetalWeight: new Prisma.Decimal('2.5'),
    weightUnit: 'GRAM',
    pricing: {
      id: 'pricing',
      pricingMode: 'FIXED',
      fixedSellingPrice: new Prisma.Decimal(100),
    },
    product: {
      status: 'ACTIVE',
      metalCategory: 'SILVER',
      makingChargeRule: {
        id: 'rule',
        method: 'FIXED_PER_PIECE',
        chargeValue: new Prisma.Decimal(0),
      },
    },
  };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    productVariant: { findFirst: vi.fn() },
    variantPricing: { upsert: vi.fn() },
    productMakingChargeRule: { findUnique: vi.fn(), upsert: vi.fn() },
    variantPriceComponent: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    variantStone: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      delete: vi.fn(),
    },
    diamondSpecification: { upsert: vi.fn(), deleteMany: vi.fn() },
  };
  const db = {
    $transaction: vi.fn((work: (client: typeof tx) => Promise<unknown>) =>
      work(tx),
    ),
  };
  const audit = { recordWith: vi.fn() };
  const pricing = { calculateVariantPriceInTransaction: vi.fn() };
  const service = new AdminPricingService(
    db as unknown as PrismaService,
    pricing as unknown as PricingService,
    audit as unknown as AuditService,
  );
  beforeEach(() => {
    vi.clearAllMocks();
    tx.productVariant.findFirst.mockResolvedValue(variant);
    tx.variantPricing.upsert.mockResolvedValue({ id: 'pricing' });
    tx.productMakingChargeRule.findUnique.mockResolvedValue(
      variant.product.makingChargeRule,
    );
    tx.productMakingChargeRule.upsert.mockResolvedValue(
      variant.product.makingChargeRule,
    );
    tx.variantPriceComponent.findMany.mockResolvedValue([]);
    tx.variantPriceComponent.findFirst.mockResolvedValue(null);
    tx.variantPriceComponent.create.mockResolvedValue({ id: 'component' });
    tx.variantStone.create.mockResolvedValue({ id: 'stone' });
    tx.variantStone.findUniqueOrThrow.mockResolvedValue({ id: 'stone' });
    tx.variantStone.findFirst.mockResolvedValue(null);
  });
  it('persists fixed prices with Decimal precision and atomic before/after audit', async () => {
    await service.configure(
      'product',
      'variant',
      { pricingMode: 'FIXED', fixedSellingPrice: '1234.5678' },
      actor,
    );
    expect(tx.variantPricing.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: {
          pricingMode: 'FIXED',
          currencyCode: 'INR',
          fixedSellingPrice: new Prisma.Decimal('1234.5678'),
        },
      }),
    );
    expect(audit.recordWith).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        eventType: 'pricing.configuration.updated',
        actorAdminUserId: 'admin',
        sessionId: 'session',
        metadata: expect.objectContaining({
          productId: 'product',
          variantId: 'variant',
          before: expect.any(Object),
          after: expect.any(Object),
        }),
      }),
    );
    expect(pricing.calculateVariantPriceInTransaction).not.toHaveBeenCalled();
  });
  it('rejects stale sibling shared-rule saves through both mutation routes before any write', async () => {
    const original = (await service.get('product', 'variant'))
      .makingChargeVersion;
    await service.saveMakingCharges(
      'product',
      'variant',
      {
        method: 'PER_GRAM',
        chargeValue: '25.123456',
        expectedMakingChargeVersion: original,
      },
      actor,
    );
    const newerRule = {
      ...variant.product.makingChargeRule,
      method: 'PER_GRAM',
      chargeValue: new Prisma.Decimal('25.123456'),
    };
    tx.productVariant.findFirst.mockResolvedValue({
      ...variant,
      product: { ...variant.product, makingChargeRule: newerRule },
    });
    tx.productMakingChargeRule.findUnique.mockResolvedValue(newerRule);
    vi.clearAllMocks();
    const latest = await service.get('product', 'sibling');
    expect(latest.makingChargeVersion).not.toBe(original);
    for (const save of [
      () =>
        service.saveMakingCharges(
          'product',
          'sibling',
          {
            method: 'FIXED_PER_PIECE',
            chargeValue: '0',
            expectedMakingChargeVersion: original,
          },
          actor,
        ),
      () =>
        service.configure(
          'product',
          'sibling',
          {
            pricingMode: 'DYNAMIC',
            makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '0' },
            expectedMakingChargeVersion: original,
          },
          actor,
        ),
    ]) {
      await expect(save()).rejects.toMatchObject({
        response: { code: 'MAKING_CHARGE_CONFLICT' },
        status: 409,
      });
    }
    expect(tx.productMakingChargeRule.upsert).not.toHaveBeenCalled();
    expect(tx.variantPricing.upsert).not.toHaveBeenCalled();
    expect(audit.recordWith).not.toHaveBeenCalled();
    await service.configure(
      'product',
      'sibling',
      { pricingMode: 'FIXED', fixedSellingPrice: '99.1234' },
      actor,
    );
    expect(tx.productMakingChargeRule.upsert).not.toHaveBeenCalled();
    expect((await service.get('product', 'sibling')).makingChargeVersion).toBe(
      latest.makingChargeVersion,
    );
    await service.saveMakingCharges(
      'product',
      'sibling',
      {
        method: 'PER_GRAM',
        chargeValue: '26',
        expectedMakingChargeVersion: latest.makingChargeVersion,
      },
      actor,
    );
    expect(tx.productMakingChargeRule.upsert).toHaveBeenCalledOnce();
    expect(
      tx.productMakingChargeRule.upsert.mock.calls[0]![0].update,
    ).not.toHaveProperty('expectedMakingChargeVersion');
  });

  it('requires a concurrency token when changing shared settings', async () => {
    await expect(
      service.configure(
        'product',
        'variant',
        {
          pricingMode: 'DYNAMIC',
          makingChargeRule: { method: 'PER_GRAM', chargeValue: '20' },
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.saveMakingCharges(
        'product',
        'variant',
        { method: 'PER_GRAM', chargeValue: '20' } as any,
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.productMakingChargeRule.upsert).not.toHaveBeenCalled();
    expect(tx.variantPricing.upsert).not.toHaveBeenCalled();
  });

  it('retains full internal output on authorized Admin pricing previews', async () => {
    pricing.calculateVariantPriceInTransaction.mockResolvedValue({
      status: 'AVAILABLE',
      currency: 'INR',
      unitPrice: '100.00',
      breakdown: {
        pricingMode: 'DYNAMIC',
        metalRateId: 'rate',
        makingCharge: '20',
        components: [],
      },
    });
    expect(await service.preview('product', 'variant')).toMatchObject({
      unitPrice: '100.00',
      breakdown: { metalRateId: 'rate', makingCharge: '20', components: [] },
    });
    pricing.calculateVariantPriceInTransaction.mockResolvedValue({
      status: 'INSPECTION_REQUIRED',
      currency: 'INR',
      unitPrice: null,
      breakdown: null,
      reason: 'CURRENT_METAL_RATE_UNAVAILABLE',
    });
    expect(await service.preview('product', 'variant')).toMatchObject({
      reason: 'CURRENT_METAL_RATE_UNAVAILABLE',
      breakdown: null,
    });
  });
  it('switches to dynamic with a null fixed price and optional making/components in the same transaction', async () => {
    await service.configure(
      'product',
      'variant',
      {
        pricingMode: 'DYNAMIC',
        expectedMakingChargeVersion: (await service.get('product', 'variant'))
          .makingChargeVersion,
        makingChargeRule: { method: 'PER_GRAM', chargeValue: '20.000001' },
        components: [
          { componentType: 'STONE', name: 'Ruby', amount: '100.1234' },
        ],
      },
      actor,
    );
    expect(tx.variantPricing.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: {
          pricingMode: 'DYNAMIC',
          currencyCode: 'INR',
          fixedSellingPrice: null,
        },
      }),
    );
    expect(tx.productMakingChargeRule.upsert).toHaveBeenCalledOnce();
    expect(tx.variantPriceComponent.deleteMany).toHaveBeenCalledWith({
      where: { variantId: 'variant' },
    });
    expect(tx.variantPriceComponent.createMany).toHaveBeenCalledOnce();
  });
  it.each([
    { pricingMode: 'INSPECTION_REQUIRED' },
    { pricingMode: 'FIXED' },
    ...[
      '0',
      '0.0000',
      '-1',
      'NaN',
      'Infinity',
      '1e3',
      '1.12345',
      '1000000000000000',
      '',
      ' 1',
      12,
      null,
    ].map((fixedSellingPrice) => ({ pricingMode: 'FIXED', fixedSellingPrice })),
    { pricingMode: 'DYNAMIC', fixedSellingPrice: '100' },
    { pricingMode: 'DYNAMIC', currencyCode: 'USD' },
    { pricingMode: 'DYNAMIC', makingChargeRule: null },
    { pricingMode: 'DYNAMIC', makingChargeRule: [] },
    { pricingMode: 'DYNAMIC', components: null },
    { pricingMode: 'DYNAMIC', components: [[]] },
    { pricingMode: 'DYNAMIC', components: [null] },
  ])('rejects invalid configuration %j', async (input) => {
    await expect(
      service.configure(
        'product',
        'variant',
        input as ConfigurePricingDto,
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.variantPricing.upsert).not.toHaveBeenCalled();
    expect(audit.recordWith).not.toHaveBeenCalled();
  });
  it.each([
    'FIXED_PER_PIECE',
    'PER_GRAM',
    'PERCENTAGE_OF_METAL_VALUE',
  ] as const)('saves %s with nonnegative precision', async (method) => {
    await service.saveMakingCharges(
      'product',
      'variant',
      {
        method,
        chargeValue: '10.123456',
        expectedMakingChargeVersion: (await service.get('product', 'variant'))
          .makingChargeVersion,
      },
      actor,
    );
    expect(tx.productMakingChargeRule.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { method, chargeValue: '10.123456' } }),
    );
  });
  it.each(['100.000001', '-1', '0.1234567', 'NaN'])(
    'rejects invalid percentage %s',
    async (chargeValue) => {
      await expect(
        service.saveMakingCharges(
          'product',
          'variant',
          {
            method: 'PERCENTAGE_OF_METAL_VALUE',
            chargeValue,
            expectedMakingChargeVersion: (
              await service.get('product', 'variant')
            ).makingChargeVersion,
          },
          actor,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
  it('allows the percentage boundary and zero making charge', async () => {
    for (const chargeValue of ['0', '100'])
      await service.saveMakingCharges(
        'product',
        'variant',
        {
          method: 'PERCENTAGE_OF_METAL_VALUE',
          chargeValue,
          expectedMakingChargeVersion: (await service.get('product', 'variant'))
            .makingChargeVersion,
        },
        actor,
      );
    expect(tx.productMakingChargeRule.upsert).toHaveBeenCalledTimes(2);
  });
  it.each(['STONE', 'LABOUR', 'OTHER'] as const)(
    'creates a valid %s component',
    async (componentType) => {
      await service.saveComponent(
        'product',
        'variant',
        undefined,
        { componentType, name: 'Charge', amount: '1.0001' },
        actor,
      );
      expect(tx.variantPriceComponent.create).toHaveBeenCalledOnce();
    },
  );
  it.each([
    { componentType: 'METAL', name: 'x', amount: '1' },
    { componentType: 'STONE', name: 'x', amount: '-1' },
    { componentType: 'STONE', name: ' ', amount: '1' },
  ])('rejects invalid component %j', async (input) => {
    await expect(
      service.saveComponent(
        'product',
        'variant',
        undefined,
        input as never,
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
  it('rejects duplicate components and atomic replacement duplicates', async () => {
    tx.variantPriceComponent.findFirst.mockResolvedValueOnce({
      id: 'duplicate',
    });
    await expect(
      service.saveComponent(
        'product',
        'variant',
        undefined,
        { componentType: 'STONE', name: 'Ruby', amount: '1' },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.configure(
        'product',
        'variant',
        {
          pricingMode: 'DYNAMIC',
          components: [
            { componentType: 'STONE', name: 'Ruby', amount: '1' },
            { componentType: 'STONE', name: 'ruby', amount: '2' },
          ],
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it('requires ownership for variant and child records', async () => {
    tx.productVariant.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.get('wrong-product', 'variant'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.removeComponent('product', 'variant', 'wrong-component', actor),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.removeStone('product', 'variant', 'wrong-stone', actor),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
  it('requires a positive metal weight and a making rule for dynamic configuration', async () => {
    tx.productVariant.findFirst
      .mockResolvedValueOnce({
        ...variant,
        netMetalWeight: new Prisma.Decimal(0),
      })
      .mockResolvedValueOnce({
        ...variant,
        netMetalWeight: new Prisma.Decimal(0),
      });
    await expect(
      service.configure(
        'product',
        'variant',
        { pricingMode: 'DYNAMIC' },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    tx.productVariant.findFirst.mockResolvedValue({
      ...variant,
      product: { ...variant.product, makingChargeRule: null },
    });
    await expect(
      service.configure(
        'product',
        'variant',
        { pricingMode: 'DYNAMIC' },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it('manages stone metadata without changing metal weight or computing prices', async () => {
    await service.saveStone(
      'product',
      'variant',
      undefined,
      {
        stoneType: 'Natural diamond',
        quantity: 2,
        totalStoneWeight: '0.500001',
        weightUnit: 'CARAT',
        diamond: {
          cut: 'Round',
          colour: 'D',
          clarity: 'VS1',
          certificationAuthority: 'Existing authority',
          certificateNumber: 'Existing number',
        },
      },
      actor,
    );
    expect(tx.variantStone.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          variantId: 'variant',
          stoneType: 'Natural diamond',
          quantity: 2,
          totalStoneWeight: '0.500001',
          weightUnit: 'CARAT',
        },
      }),
    );
    expect(tx.diamondSpecification.upsert).toHaveBeenCalledOnce();
    expect(pricing.calculateVariantPriceInTransaction).not.toHaveBeenCalled();
  });
  it.each([
    { quantity: 0 },
    { quantity: '2' },
    { totalStoneWeight: '0', weightUnit: 'CARAT' },
    { totalStoneWeight: '1' },
    { weightUnit: 'OUNCE' },
    { diamond: [] },
  ])('rejects invalid stone configuration %j', async (override) => {
    await expect(
      service.saveStone(
        'product',
        'variant',
        undefined,
        { stoneType: 'Ruby', quantity: 1, ...override } as never,
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
  it('returns authoritative inspection-required results with null price/breakdown', async () => {
    const result = {
      status: 'INSPECTION_REQUIRED',
      currency: 'INR',
      unitPrice: null,
      breakdown: null,
      reason: 'CURRENT_METAL_RATE_UNAVAILABLE',
    };
    pricing.calculateVariantPriceInTransaction.mockResolvedValueOnce(result);
    expect(await service.preview('product', 'variant')).toMatchObject({
      variantId: 'variant',
      ...result,
    });
    expect(pricing.calculateVariantPriceInTransaction).toHaveBeenCalledWith(
      tx,
      'variant',
    );
    expect(audit.recordWith).not.toHaveBeenCalled();
    expect(tx.variantPricing.upsert).not.toHaveBeenCalled();
  });
});
