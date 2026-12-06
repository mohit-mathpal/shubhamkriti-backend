import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import request from 'supertest';
import {
  catalogueAuthorizationFixture,
  type CatalogueAuthorizationFixture,
} from './helpers/catalogue-authorization.js';
import {
  ListProductsDto,
  type ProductDto,
} from '../src/features/catalogue/catalogue.dto.js';
import { InventoryService } from '../src/features/inventory/inventory.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';

describe('Catalogue-to-customer PostgreSQL journey', () => {
  let f: CatalogueAuthorizationFixture;
  const root = '/api/v1/admin/catalogue/products';
  const auth = () => `Bearer ${f.users['ADMIN']!.token}`;
  const photo = () =>
    sharp({
      create: { width: 3, height: 3, channels: 3, background: '#c5a85c' },
    })
      .png()
      .toBuffer();
  beforeAll(async () => {
    f = await catalogueAuthorizationFixture();
  }, 120000);
  afterAll(async () => {
    await f?.close();
  });

  it('manages jewellery groups through the admin API and exposes only active public groups', async () => {
    const groupsRoot = '/api/v1/admin/catalogue/jewellery-groups';
    const slug = `gemstone-${randomUUID()}`;
    const group = (
      await request(f.app.getHttpServer())
        .post(groupsRoot)
        .set('Authorization', auth())
        .send({ name: 'Gemstone', slug, displayOrder: 4, metalFamily: null })
        .expect(201)
    ).body;
    await request(f.app.getHttpServer())
      .post(groupsRoot)
      .set('Authorization', auth())
      .send({ name: 'Duplicate', slug })
      .expect(409);
    await request(f.app.getHttpServer())
      .patch(`${groupsRoot}/${group.id}`)
      .set('Authorization', auth())
      .send({ description: 'Coloured gemstone jewellery', displayOrder: 3 })
      .expect(200);
    const publicGroups = (
      await request(f.app.getHttpServer())
        .get('/api/v1/catalogue/jewellery-groups')
        .expect(200)
    ).body;
    expect(
      publicGroups.find((entry: { id: string }) => entry.id === group.id),
    ).toMatchObject({
      name: 'Gemstone',
      description: 'Coloured gemstone jewellery',
      displayOrder: 3,
    });
    expect(
      publicGroups.find((entry: { id: string }) => entry.id === group.id),
    ).not.toHaveProperty('status');
    await request(f.app.getHttpServer())
      .patch(`${groupsRoot}/${group.id}`)
      .set('Authorization', auth())
      .send({ status: 'INACTIVE' })
      .expect(200);
    const inactive = (
      await request(f.app.getHttpServer())
        .get('/api/v1/catalogue/jewellery-groups')
        .expect(200)
    ).body;
    expect(
      inactive.some((entry: { id: string }) => entry.id === group.id),
    ).toBe(false);
    await request(f.app.getHttpServer())
      .get(groupsRoot)
      .set('Authorization', `Bearer ${f.users['NONE']!.token}`)
      .expect(403);
  });

  it('finds overlapping jewellery groups by category and every gold purity with accurate pagination', async () => {
    const actor = f.users['ADMIN']!.principal;
    const gold = '00000000-0000-4000-8000-000000000001';
    const silver = '00000000-0000-4000-8000-000000000002';
    const diamond = '00000000-0000-4000-8000-000000000003';
    const prefix = `groups-${randomUUID()}`;
    const products = [];
    for (const metalCategory of [
      'GOLD_9K',
      'GOLD_18K',
      'GOLD_22K',
      'GOLD_24K',
    ] as const) {
      products.push(
        await f.catalogue.createProduct(
          {
            ...f.input(),
            name: `${prefix}-${metalCategory}`,
            metalCategory,
            status: 'ACTIVE',
            jewelleryGroupIds:
              metalCategory === 'GOLD_18K' ? [gold, diamond] : [gold],
          },
          actor,
        ),
      );
    }
    const silverRing = await f.catalogue.createProduct(
      {
        ...f.input(),
        name: `${prefix}-silver-diamond`,
        status: 'ACTIVE',
        jewelleryGroupIds: [silver, diamond],
      },
      actor,
    );
    const bangles = await f.catalogue.saveCategory(
      undefined,
      { name: `${prefix}-bangles`, slug: `${prefix}-bangles` },
      actor,
    );
    await f.catalogue.createProduct(
      {
        ...f.input(),
        categoryId: bangles.id,
        name: `${prefix}-bangle`,
        status: 'ACTIVE',
        jewelleryGroupIds: [silver, diamond],
      },
      actor,
    );

    const query = async (filters: Record<string, string | number>) => {
      const params = { search: prefix, ...filters };
      const [full, listing] = await Promise.all([
        request(f.app.getHttpServer())
          .get('/api/v1/catalogue/products')
          .query(params)
          .expect(200),
        request(f.app.getHttpServer())
          .get('/api/v1/catalogue/listing')
          .query(params)
          .expect('Cache-Control', 'no-store')
          .expect(200),
      ]);
      expect(listing.body).toMatchObject({
        total: full.body.total,
        page: full.body.page,
        limit: full.body.limit,
        items: full.body.items.map(
          (item: {
            id: string;
            variants: {
              isDefault: boolean;
              price: unknown;
              availability: unknown;
            }[];
          }) => {
            const variant = item.variants.find((variant) => variant.isDefault)!;
            return {
              id: item.id,
              variant: {
                price: variant.price,
                availability: variant.availability,
              },
            };
          },
        ),
      });
      return full.body;
    };
    const rings = await query({
      jewelleryGroupId: diamond,
      categoryId: f.category.id,
      limit: 1,
      page: 2,
    });
    expect(rings).toMatchObject({ total: 2, page: 2, limit: 1 });
    expect(rings.items).toHaveLength(1);
    expect((await query({ jewelleryGroupId: diamond })).total).toBe(3);
    expect(
      (await query({ metalFamily: 'GOLD', categoryId: f.category.id })).total,
    ).toBe(4);
    expect(
      (
        await query({
          jewelleryGroupId: gold,
          metalFamily: 'GOLD',
          metalCategory: 'GOLD_18K',
        })
      ).total,
    ).toBe(1);
    expect(
      (await query({ metalFamily: 'GOLD', metalCategory: 'SILVER' })).total,
    ).toBe(0);
    expect(
      (
        await query({
          metalFamily: 'GOLD',
          sort: 'name_asc',
          limit: 1,
          page: 8,
        })
      ).items,
    ).toEqual([]);
    expect(
      (
        await f.catalogue.listProducts(
          Object.assign(new ListProductsDto(), {
            jewelleryGroupId: diamond,
            categoryId: f.category.id,
            search: prefix,
          }),
        )
      ).total,
    ).toBe(2);

    const before = (
      await request(f.app.getHttpServer())
        .get(`/api/v1/catalogue/products/${silverRing.slug}`)
        .expect(200)
    ).body;
    await f.catalogue.updateProduct(
      silverRing.id,
      { jewelleryGroupIds: [silver] },
      actor,
    );
    const after = (
      await request(f.app.getHttpServer())
        .get(`/api/v1/catalogue/products/${silverRing.slug}`)
        .expect(200)
    ).body;
    expect(after.variants[0].price).toEqual(before.variants[0].price);
    expect(
      after.jewelleryGroups.map((group: { id: string }) => group.id),
    ).toEqual([silver]);
    expect(
      (await query({ jewelleryGroupId: diamond, categoryId: f.category.id }))
        .total,
    ).toBe(1);
    await expect(
      f.catalogue.saveJewelleryGroup(diamond, { status: 'INACTIVE' }, actor),
    ).rejects.toThrow('Reassign');
    await expect(
      f.catalogue.updateProduct(
        products[0]!.id,
        { jewelleryGroupIds: [silver] },
        actor,
      ),
    ).rejects.toThrow('does not match');
  });

  it('rejects stale sibling making updates and serves the latest backend-calculated public price', async () => {
    const actor = f.users['ADMIN']!.principal;
    const input: ProductDto = f.input();
    input.initialVariant.pricing = { pricingMode: 'DYNAMIC' };
    const p = await f.catalogue.createProduct(
      Object.assign(input, { status: 'ACTIVE' as const }),
      actor,
    );
    const a = p.variants[0]!.id;
    const b = await f.catalogue.saveVariant(
      p.id,
      undefined,
      {
        sku: randomUUID(),
        netMetalWeight: '1',
        weightUnit: 'GRAM',
        pricing: { pricingMode: 'DYNAMIC' },
      },
      actor,
    );
    await f.prisma.metalRate.create({
      data: {
        metalCategory: 'SILVER',
        rateAmount: '100',
        basisWeight: '1',
        basisUnit: 'GRAM',
        effectiveAt: new Date('2020-01-01'),
      },
    });
    const first = await f.pricing.get(p.id, a);
    const second = await f.pricing.get(p.id, b.id);
    expect(first.makingChargeVersion).toBe(second.makingChargeVersion);
    await f.pricing.saveMakingCharges(
      p.id,
      a,
      {
        method: 'FIXED_PER_PIECE',
        chargeValue: '50.123456',
        expectedMakingChargeVersion: first.makingChargeVersion,
      },
      actor,
    );
    await expect(
      f.pricing.saveMakingCharges(
        p.id,
        b.id,
        {
          method: 'PER_GRAM',
          chargeValue: '0',
          expectedMakingChargeVersion: second.makingChargeVersion,
        },
        actor,
      ),
    ).rejects.toMatchObject({
      response: { code: 'MAKING_CHARGE_CONFLICT' },
      status: 409,
    });
    const latestA = await f.pricing.get(p.id, a);
    const latestB = await f.pricing.get(p.id, b.id);
    expect(latestA.makingChargeVersion).toBe(latestB.makingChargeVersion);
    await f.pricing.configure(
      p.id,
      b.id,
      { pricingMode: 'FIXED', fixedSellingPrice: '77.1234' },
      actor,
    );
    expect((await f.pricing.get(p.id, a)).makingChargeVersion).toBe(
      latestA.makingChargeVersion,
    );
    const response = await request(f.app.getHttpServer())
      .get(`/api/v1/catalogue/products/${p.slug}`)
      .expect(200);
    const variants = response.body.variants as Array<{
      id: string;
      price: { unitPrice: string };
    }>;
    expect(variants.find((v) => v.id === a)!.price).toEqual({
      status: 'AVAILABLE',
      currency: 'INR',
      unitPrice: '300.12',
    });
    expect(variants.find((v) => v.id === b.id)!.price.unitPrice).toBe('77.12');
    const listing = await request(f.app.getHttpServer())
      .get('/api/v1/catalogue/listing')
      .query({ search: p.slug })
      .expect(200);
    expect(listing.body.items).toMatchObject([
      { id: p.id, variant: { price: variants.find((v) => v.id === a)!.price } },
    ]);
    for (const internal of [
      'breakdown',
      'reason',
      'makingCharge',
      'metalRateId',
    ])
      expect(JSON.stringify(response.body)).not.toContain(internal);
  });

  it('keeps drafts private, publishes configured variants and hides archived records', async () => {
    const input = f.input();
    const created = await request(f.app.getHttpServer())
      .post(root)
      .set('Authorization', auth())
      .send(input)
      .expect(201);
    const productId = (created.body as { id: string }).id;
    await request(f.app.getHttpServer())
      .get(`/api/v1/catalogue/products/${input.slug}`)
      .expect(404);
    const draftListing = await request(f.app.getHttpServer())
      .get(`/api/v1/catalogue/products?search=${input.slug}`)
      .expect(200);
    expect(draftListing.body).toMatchObject({ items: [], total: 0 });
    const upload = await request(f.app.getHttpServer())
      .post(`${root}/${productId}/media/upload`)
      .set('Authorization', auth())
      .field('altText', 'Real uploaded ring')
      .field('displayOrder', '0')
      .field('isPrimary', 'true')
      .attach('file', await photo(), {
        filename: '../../untrusted.png',
        contentType: 'image/png',
      })
      .expect(201);
    const mediaUrl = (upload.body as { mediaUrl: string }).mediaUrl;
    expect(mediaUrl).toMatch(/^\/media\/[a-f0-9]{32}\.png$/);
    await request(f.app.getHttpServer()).get(`/api/v1${mediaUrl}`).expect(404);
    await request(f.app.getHttpServer())
      .get(`/api/v1${mediaUrl}`)
      .set('Authorization', auth())
      .expect(200)
      .expect('X-Content-Type-Options', 'nosniff');
    await request(f.app.getHttpServer())
      .patch(`${root}/${productId}`)
      .set('Authorization', auth())
      .send({ status: 'ACTIVE' })
      .expect(200);
    const published = await request(f.app.getHttpServer())
      .get(`/api/v1/catalogue/products/${input.slug}`)
      .expect(200);
    expect(published.body).toMatchObject({
      slug: input.slug,
      media: [{ mediaUrl, altText: 'Real uploaded ring' }],
      variants: [
        {
          price: { status: 'AVAILABLE', unitPrice: '1000.00' },
          availability: { status: 'OUT_OF_STOCK', availableQuantity: 0 },
        },
      ],
    });
    const encoded = JSON.stringify(published.body);
    for (const privateField of [
      'makingChargeRule',
      'breakdown',
      'fixedSellingPrice',
      'priceComponents',
      'createdAt',
      'sessionId',
    ])
      expect(encoded).not.toContain(privateField);
    await request(f.app.getHttpServer()).get(`/api/v1${mediaUrl}`).expect(200);
    const identity = await request(f.app.getHttpServer())
      .get(`/api/v1/catalogue/products/${input.slug}/identity`)
      .expect('Cache-Control', 'no-store')
      .expect(200);
    const purchase = await request(f.app.getHttpServer())
      .get(`/api/v1/catalogue/products/${input.slug}/purchase`)
      .expect('Cache-Control', 'no-store')
      .expect(200);
    expect(identity.body).toMatchObject({
      id: productId,
      media: published.body.media,
    });
    expect(identity.body).not.toHaveProperty('variants');
    expect(purchase.body).toMatchObject({
      id: productId,
      variants: published.body.variants,
    });
    expect(purchase.body).not.toHaveProperty('media');
    await request(f.app.getHttpServer())
      .get(`/api/v1${mediaUrl}?width=32`)
      .set('Accept', 'image/webp')
      .expect('Content-Type', /^image\/webp/)
      .expect('Cache-Control', 'private, no-store')
      .expect(200);
    const listing = await request(f.app.getHttpServer())
      .get(`/api/v1/catalogue/listing?search=${input.slug}`)
      .expect(200);
    expect(listing.body).toMatchObject({
      total: 1,
      items: [{ media: published.body.media }],
      categories: expect.arrayContaining([
        expect.objectContaining({ id: f.category.id }),
      ]),
      groups: expect.arrayContaining([
        expect.objectContaining({ name: 'Silver' }),
      ]),
    });
    await request(f.app.getHttpServer())
      .post(`${root}/${productId}/archive`)
      .set('Authorization', auth())
      .expect(201);
    await request(f.app.getHttpServer())
      .get(`/api/v1/catalogue/products/${input.slug}`)
      .expect(404);
    await request(f.app.getHttpServer()).get(`/api/v1${mediaUrl}`).expect(404);
    await request(f.app.getHttpServer())
      .get(`/api/v1${mediaUrl}?width=32`)
      .set('Accept', 'image/webp')
      .expect(404);
    for (const part of ['identity', 'purchase']) {
      await request(f.app.getHttpServer())
        .get(`/api/v1/catalogue/products/${input.slug}/${part}`)
        .expect(404);
    }
    expect(
      (
        await request(f.app.getHttpServer()).get(
          `/api/v1/catalogue/listing?search=${input.slug}`,
        )
      ).body,
    ).toMatchObject({ total: 0, items: [] });
  });

  it('returns independently calculated selected variant prices, excludes inactive variants and respects default switching', async () => {
    const p = await f.product();
    const second = await f.catalogue.saveVariant(
      p.id,
      undefined,
      {
        ...f.input().initialVariant,
        sku: randomUUID(),
        pricing: {
          pricingMode: 'FIXED' as const,
          fixedSellingPrice: '1234.5678',
        },
      },
      f.users['ADMIN']!.principal,
    );
    const inactive = await f.catalogue.saveVariant(
      p.id,
      undefined,
      { ...f.input().initialVariant, sku: randomUUID(), isActive: false },
      f.users['ADMIN']!.principal,
    );
    await f.catalogue.saveVariant(
      p.id,
      second.id,
      { isDefault: true },
      f.users['ADMIN']!.principal,
    );
    await f.catalogue.updateProduct(
      p.id,
      { status: 'ACTIVE' },
      f.users['ADMIN']!.principal,
    );
    const response = await request(f.app.getHttpServer())
      .get(`/api/v1/catalogue/products/${p.slug}`)
      .expect(200);
    const variants = (
      response.body as {
        variants: {
          id: string;
          isDefault: boolean;
          price: { unitPrice: string };
        }[];
      }
    ).variants;
    expect(variants).toHaveLength(2);
    expect(variants.some((variant) => variant.id === inactive.id)).toBe(false);
    expect(variants[0]).toMatchObject({
      id: second.id,
      isDefault: true,
      price: { unitPrice: '1234.57' },
    });
    expect(variants[1]).toMatchObject({
      id: p.variants[0]!.id,
      isDefault: false,
      price: { unitPrice: '1000.00' },
    });
  });

  it('does not fabricate a zero price when the current metal rate is absent or future-dated', async () => {
    const input: ProductDto = f.input();
    input.metalCategory = 'GOLD_24K';
    input.initialVariant.pricing = { pricingMode: 'DYNAMIC' };
    const p = await f.catalogue.createProduct(
      input,
      f.users['ADMIN']!.principal,
    );
    await f.catalogue.updateProduct(
      p.id,
      { status: 'ACTIVE', fulfilmentType: 'MADE_TO_ORDER' },
      f.users['ADMIN']!.principal,
    );
    await f.prisma.metalRate.create({
      data: {
        metalCategory: 'GOLD_24K',
        rateAmount: '100',
        basisWeight: '1',
        basisUnit: 'GRAM',
        effectiveAt: new Date(Date.now() + 86400000),
      },
    });
    const response = await request(f.app.getHttpServer())
      .get(`/api/v1/catalogue/products/${p.slug}`)
      .expect(200);
    expect(response.body).toMatchObject({
      variants: [
        {
          price: {
            status: 'INSPECTION_REQUIRED',
            unitPrice: null,
            message: 'Price confirmation is required.',
          },
          availability: {
            status: 'MADE_TO_ORDER',
            readyToShip: false,
            madeToOrder: true,
          },
        },
      ],
    });
    expect(JSON.stringify(response.body)).not.toContain(
      'CURRENT_METAL_RATE_UNAVAILABLE',
    );
  });

  it('calculates dynamic prices using the existing effective-dated rate and making rule', async () => {
    const input: ProductDto = f.input();
    input.metalCategory = 'GOLD_9K';
    input.initialVariant.pricing = { pricingMode: 'DYNAMIC' };
    await f.prisma.metalRate.create({
      data: {
        metalCategory: 'GOLD_9K',
        rateAmount: '100',
        basisWeight: '1',
        basisUnit: 'GRAM',
        effectiveAt: new Date('2020-01-01T00:00:00Z'),
      },
    });
    const p = await f.catalogue.createProduct(
      Object.assign({}, input, { status: 'ACTIVE' as const }),
      f.users['ADMIN']!.principal,
    );
    const response = await request(f.app.getHttpServer())
      .get(`/api/v1/catalogue/products/${p.slug}`)
      .expect(200);
    expect(response.body).toMatchObject({
      variants: [{ price: { status: 'AVAILABLE', unitPrice: '275.00' } }],
    });
  });

  it('supports stable pagination/search/category/metal/fulfilment filtering', async () => {
    const prefix = `selection-${randomUUID()}`;
    for (const suffix of ['c', 'a', 'b'])
      await f.catalogue.createProduct(
        {
          ...f.input(),
          name: `${prefix}-${suffix}`,
          status: 'ACTIVE',
          fulfilmentType: 'BOTH',
        },
        f.users['ADMIN']!.principal,
      );
    const response = await request(f.app.getHttpServer())
      .get(
        `/api/v1/catalogue/products?search=${prefix}&categoryId=${f.category.id}&metalCategory=SILVER&fulfilmentType=BOTH&sort=name_asc&page=2&limit=1`,
      )
      .expect(200);
    expect(response.body).toMatchObject({
      total: 3,
      page: 2,
      limit: 1,
      items: [{ name: `${prefix}-b` }],
    });
  });

  it('reports existing inventory less reservations and exposes selected counts only to staff', async () => {
    const p = await f.product();
    const variantId = p.variants[0]!.id;
    const inventory = new InventoryService(
      f.prisma as unknown as PrismaService,
    );
    await inventory.stockIn(variantId, 5, {
      actorStaffId: f.users['ADMIN']!.user.id,
      reason: 'Integration verification',
    });
    await inventory.reserve({
      variantId,
      quantity: 2,
      referenceType: 'VERIFICATION',
      referenceId: randomUUID(),
      expiresAt: new Date(Date.now() + 600000),
    });
    await f.catalogue.updateProduct(
      p.id,
      { status: 'ACTIVE' },
      f.users['ADMIN']!.principal,
    );
    const detail = await request(f.app.getHttpServer())
      .get(`/api/v1/catalogue/products/${p.slug}`)
      .expect(200);
    expect(detail.body).toMatchObject({
      variants: [
        {
          availability: {
            status: 'IN_STOCK',
            availableQuantity: 3,
            readyToShip: true,
          },
        },
      ],
    });
    expect(JSON.stringify(detail.body)).not.toContain('quantityReserved');
    const staffDetail = await request(f.app.getHttpServer())
      .get(`${root}/${p.id}`)
      .set('Authorization', auth())
      .expect(200);
    expect(staffDetail.body).toMatchObject({
      variants: [{ inventory: { quantityOnHand: 5, quantityReserved: 2 } }],
    });
  });

  it('rejects bad images and metadata collisions without leaving uploaded bytes', async () => {
    const p = await f.product();
    const before = f.storage.images.size;
    await request(f.app.getHttpServer())
      .post(`${root}/${p.id}/media/upload`)
      .set('Authorization', auth())
      .field('altText', 'Not a real photo')
      .field('displayOrder', '0')
      .attach('file', Buffer.from('<script>bad</script>'), {
        filename: 'looks-valid.png',
        contentType: 'image/png',
      })
      .expect(415);
    expect(f.storage.images.size).toBe(before);
    const path = `${root}/${p.id}/media/upload`;
    await request(f.app.getHttpServer())
      .post(path)
      .set('Authorization', auth())
      .field('altText', 'Ring')
      .field('displayOrder', '0')
      .attach('file', await photo(), {
        filename: 'ring.png',
        contentType: 'image/png',
      })
      .expect(201);
    const stored = f.storage.images.size;
    await request(f.app.getHttpServer())
      .post(path)
      .set('Authorization', auth())
      .field('altText', 'Duplicate order')
      .field('displayOrder', '0')
      .attach('file', await photo(), {
        filename: 'ring.png',
        contentType: 'image/png',
      })
      .expect(409);
    expect(f.storage.images.size).toBe(stored);
    expect(
      await f.prisma.productMedia.count({ where: { productId: p.id } }),
    ).toBe(1);
  });

  it('enforces upload authentication, denies historical roles and rejects arbitrary metadata paths', async () => {
    const p = await f.product();
    await request(f.app.getHttpServer())
      .post(`${root}/${p.id}/media/upload`)
      .expect(401);
    await request(f.app.getHttpServer())
      .post(`${root}/${p.id}/media/upload`)
      .set('Authorization', `Bearer ${f.users['CATALOGUE_MANAGER']!.token}`)
      .expect(403);
    await request(f.app.getHttpServer())
      .post(`${root}/${p.id}/media`)
      .set('Authorization', auth())
      .send({
        mediaUrl: '/media/pretend.png',
        altText: 'Unstored',
        displayOrder: 0,
      })
      .expect(400);
  });
});
