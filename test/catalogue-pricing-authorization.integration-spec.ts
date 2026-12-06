import { ForbiddenException } from '@nestjs/common';
import type {
  UpdateCategoryDto,
  UpdateMediaDto,
  UpdateProductDto,
  UpdateVariantDto,
} from '../src/features/catalogue/catalogue.dto.js';
import {
  catalogueAuthorizationFixture,
  type CatalogueAuthorizationFixture,
} from './helpers/catalogue-authorization.js';

describe('Catalogue pricing service authorization on PostgreSQL 18', () => {
  let f: CatalogueAuthorizationFixture;
  beforeAll(async () => {
    f = await catalogueAuthorizationFixture();
  }, 120000);
  afterAll(async () => {
    await f?.close();
  });

  it.each(['SUPER_ADMIN', 'ADMIN'])(
    '%s retains complete pricing creation and configuration through services',
    async (role) => {
      const actor = f.users[role]!.principal;
      const product = await f.catalogue.createProduct(f.input(), actor);
      const variant = await f.catalogue.saveVariant(
        product.id,
        undefined,
        f.input().initialVariant,
        actor,
      );
      await f.pricing.configure(
        product.id,
        variant.id,
        {
          pricingMode: 'DYNAMIC',
          makingChargeRule: { method: 'PER_GRAM', chargeValue: '12' },
          expectedMakingChargeVersion: (
            await f.pricing.get(product.id, variant.id)
          ).makingChargeVersion,
          components: [{ componentType: 'STONE', name: 'Ruby', amount: '25' }],
        },
        actor,
      );
      expect(
        await f.prisma.variantPricing.findUnique({
          where: { variantId: variant.id },
        }),
      ).toMatchObject({ pricingMode: 'DYNAMIC', fixedSellingPrice: null });
      expect(
        await f.prisma.productMakingChargeRule.findUnique({
          where: { productId: product.id },
        }),
      ).toMatchObject({ method: 'PER_GRAM' });
      expect(
        await f.prisma.variantPriceComponent.count({
          where: { variantId: variant.id },
        }),
      ).toBe(1);
      const read = await f.catalogue.getProduct(product.id, actor);
      expect(read).toHaveProperty('makingChargeRule');
      expect(read.variants[0]).toHaveProperty('pricing');
    },
  );

  it.each([
    'CATALOGUE_MANAGER',
    'INVENTORY_MANAGER',
    'ORDER_MANAGER',
    'CUSTOMER_SUPPORT',
    'NONE',
    'MULTIPLE',
  ])(
    '%s cannot bypass authorization by invoking pricing mutation services directly',
    async (role) => {
      const product = await f.product();
      const variantId = product.variants[0]!.id;
      const actor = f.users[role]!.principal;
      const admin = f.users['ADMIN']!.principal;
      const component = await f.pricing.saveComponent(
        product.id,
        variantId,
        undefined,
        { componentType: 'STONE', name: 'Ruby', amount: '25' },
        admin,
      );
      const stone = await f.pricing.saveStone(
        product.id,
        variantId,
        undefined,
        { stoneType: 'Ruby', quantity: 1 },
        admin,
      );
      const before = await f.state();
      const calls = [
        () => f.catalogue.createProduct(f.input(), actor),
        () =>
          f.catalogue.saveVariant(
            product.id,
            undefined,
            f.input().initialVariant,
            actor,
          ),
        () =>
          f.catalogue.updateProduct(
            product.id,
            { metalCategory: 'GOLD_18K' },
            actor,
          ),
        () =>
          f.catalogue.saveVariant(
            product.id,
            variantId,
            { netMetalWeight: '99' },
            actor,
          ),
        () =>
          f.catalogue.saveVariant(
            product.id,
            variantId,
            { weightUnit: 'KILOGRAM' },
            actor,
          ),
        () =>
          f.pricing.configure(
            product.id,
            variantId,
            { pricingMode: 'FIXED', fixedSellingPrice: '1' },
            actor,
          ),
        () =>
          f.pricing.configure(
            product.id,
            variantId,
            { pricingMode: 'DYNAMIC' },
            actor,
          ),
        () =>
          f.pricing.saveMakingCharges(
            product.id,
            variantId,
            {
              method: 'PER_GRAM',
              chargeValue: '999',
              expectedMakingChargeVersion: 'a'.repeat(64),
            },
            actor,
          ),
        () =>
          f.pricing.saveComponent(
            product.id,
            variantId,
            undefined,
            { componentType: 'OTHER', name: 'Other', amount: '1' },
            actor,
          ),
        () =>
          f.pricing.saveComponent(
            product.id,
            variantId,
            component.id,
            { amount: '1' },
            actor,
          ),
        () =>
          f.pricing.removeComponent(product.id, variantId, component.id, actor),
        () =>
          f.pricing.saveStone(
            product.id,
            variantId,
            undefined,
            { stoneType: 'Ruby', quantity: 1 },
            actor,
          ),
        () =>
          f.pricing.saveStone(
            product.id,
            variantId,
            stone.id,
            { quantity: 2 },
            actor,
          ),
        () => f.pricing.removeStone(product.id, variantId, stone.id, actor),
      ];
      for (const call of calls)
        await expect(call()).rejects.toBeInstanceOf(ForbiddenException);
      expect(await f.state()).toEqual(before);
    },
  );

  it('blocks nested Prisma pricing writes before an unrestricted product update can reach the database', async () => {
    const product = await f.product();
    const actor = f.users['CATALOGUE_MANAGER']!.principal;
    const before = await f.state();
    for (const input of [
      { makingChargeRule: { update: { chargeValue: '999' } } },
      {
        variants: { updateMany: { where: {}, data: { netMetalWeight: '99' } } },
      },
      {
        variants: {
          update: {
            where: { id: product.variants[0]!.id },
            data: {
              priceComponents: {
                create: {
                  componentType: 'STONE',
                  name: 'Injected',
                  amount: '999',
                },
              },
            },
          },
        },
      },
    ]) {
      // Runtime input from any future caller must not be trusted as a DTO.
      await expect(
        f.catalogue.updateProduct(product.id, input as UpdateProductDto, actor),
      ).rejects.toThrow();
      await expect(
        f.catalogue.updateProduct(
          product.id,
          input as UpdateProductDto,
          f.users['ADMIN']!.principal,
        ),
      ).rejects.toThrow('Invalid catalogue');
    }
    for (const input of [
      { pricing: { pricingMode: 'DYNAMIC' } },
      { components: [] },
      { stones: [] },
      { makingChargeRule: null },
    ]) {
      await expect(
        f.catalogue.saveVariant(
          product.id,
          product.variants[0]!.id,
          input as UpdateVariantDto,
          actor,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        f.catalogue.saveVariant(
          product.id,
          product.variants[0]!.id,
          input as UpdateVariantDto,
          f.users['ADMIN']!.principal,
        ),
      ).rejects.toThrow('Invalid catalogue');
    }
    expect(await f.state()).toEqual(before);
  });

  it('preserves non-pricing service edits and defaults, with pricing absent from reads and mutation responses', async () => {
    const product = await f.product();
    const variant = await f.catalogue.saveVariant(
      product.id,
      undefined,
      f.input().initialVariant,
      f.users['ADMIN']!.principal,
    );
    const actor = {
      ...f.users['ADMIN']!.principal,
      rolePermissions: new Map([
        ['ADMIN', new Set(['catalogue.read', 'catalogue.update'])],
      ]),
    };
    const before = await f.state();
    await f.catalogue.updateProduct(
      product.id,
      { name: 'Content edit', description: 'Edited' },
      actor,
    );
    const changed = await f.catalogue.saveVariant(
      product.id,
      variant.id,
      { isDefault: true, sku: 'CONTENT-EDIT' },
      actor,
    );
    expect(changed).not.toHaveProperty('pricing');
    expect(await f.catalogue.getProduct(product.id, actor)).not.toHaveProperty(
      'makingChargeRule',
    );
    expect(
      (await f.catalogue.listVariants(product.id, actor)).every(
        (v) => !Object.hasOwn(v, 'pricing'),
      ),
    ).toBe(true);
    // Missing actor fails closed for pricing disclosure.
    expect(await f.catalogue.getProduct(product.id)).not.toHaveProperty(
      'makingChargeRule',
    );
    expect(
      (await f.catalogue.listVariants(product.id)).every(
        (v) => !Object.hasOwn(v, 'pricing'),
      ),
    ).toBe(true);
    const after = await f.state();
    for (const key of [
      'pricing',
      'making',
      'components',
      'stones',
      'diamonds',
    ] as const)
      expect(after[key]).toEqual(before[key]);
  });

  it('prevents pricing relation writes through category and media service inputs', async () => {
    const p = await f.product();
    const admin = f.users['ADMIN']!.principal;
    const actor = f.users['CATALOGUE_MANAGER']!.principal;
    const media = await f.catalogue.saveMedia(
      p.id,
      undefined,
      {
        mediaUrl: '/media/boundary.jpg',
        altText: 'Boundary',
        displayOrder: 0,
      },
      admin,
    );
    const before = await f.state();
    const categoryInput = {
      products: {
        update: {
          where: { id: p.id },
          data: { makingChargeRule: { update: { chargeValue: '999' } } },
        },
      },
    } as UpdateCategoryDto;
    const mediaInput = {
      product: {
        update: { makingChargeRule: { update: { chargeValue: '999' } } },
      },
    } as UpdateMediaDto;
    await expect(
      f.catalogue.saveCategory(f.category.id, categoryInput, actor),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      f.catalogue.saveMedia(p.id, media.id, mediaInput, actor),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      f.catalogue.saveCategory(f.category.id, categoryInput, admin),
    ).rejects.toThrow('Invalid catalogue');
    await expect(
      f.catalogue.saveMedia(p.id, media.id, mediaInput, admin),
    ).rejects.toThrow('Invalid catalogue');
    expect(await f.state()).toEqual(before);
  });
});
