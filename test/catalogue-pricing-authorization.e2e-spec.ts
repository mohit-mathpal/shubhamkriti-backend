import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import sharp from 'sharp';
import {
  authorizationConfig,
  catalogueAuthorizationFixture,
  type CatalogueAuthorizationFixture,
} from './helpers/catalogue-authorization.js';

const root = '/api/v1/admin/catalogue/products';
const pricingRoot = (productId: string, variantId: string) =>
  `/api/v1/admin/pricing/products/${productId}/variants/${variantId}`;
const deniedRoles = [
  'CATALOGUE_MANAGER',
  'INVENTORY_MANAGER',
  'ORDER_MANAGER',
  'CUSTOMER_SUPPORT',
  'NONE',
  'MULTIPLE',
];

describe('Catalogue pricing authorization with real PostgreSQL Admin sessions', () => {
  let f: CatalogueAuthorizationFixture;
  beforeAll(async () => {
    f = await catalogueAuthorizationFixture();
  }, 120000);
  afterAll(async () => {
    await f?.close();
  });
  const auth = (role: string) => `Bearer ${f.users[role]!.token}`;

  it.each(['SUPER_ADMIN', 'ADMIN'])(
    '%s creates complete products and variants with fixed and dynamic pricing',
    async (role) => {
      for (const pricing of [
        { pricingMode: 'FIXED', fixedSellingPrice: '1234.5678' },
        { pricingMode: 'DYNAMIC' },
      ]) {
        const input = f.input();
        const result = await request(f.app.getHttpServer())
          .post(root)
          .set('Authorization', auth(role))
          .send({
            ...input,
            initialVariant: { ...input.initialVariant, pricing },
          })
          .expect(201);
        const product = result.body as {
          id: string;
          variants: { id: string; pricing: { pricingMode: string } }[];
          makingChargeRule: object;
        };
        expect(product.makingChargeRule).toBeDefined();
        expect(product.variants[0]!.pricing.pricingMode).toBe(
          pricing.pricingMode,
        );
        const variant = await request(f.app.getHttpServer())
          .post(`${root}/${product.id}/variants`)
          .set('Authorization', auth(role))
          .send({ ...input.initialVariant, sku: randomUUID(), pricing })
          .expect(201);
        const variantId = (variant.body as { id: string }).id;
        expect(
          await f.prisma.variantPricing.findUnique({ where: { variantId } }),
        ).toMatchObject({ pricingMode: pricing.pricingMode });
        expect(
          await f.prisma.productMakingChargeRule.findUnique({
            where: { productId: product.id },
          }),
        ).not.toBeNull();
        await request(f.app.getHttpServer())
          .patch(`${root}/${product.id}`)
          .set('Authorization', auth(role))
          .send({ metalCategory: 'GOLD_18K' })
          .expect(200);
        await request(f.app.getHttpServer())
          .patch(`${root}/${product.id}/variants/${variantId}`)
          .set('Authorization', auth(role))
          .send({ netMetalWeight: '3.5', weightUnit: 'GRAM' })
          .expect(200);
        const read = await request(f.app.getHttpServer())
          .get(`${root}/${product.id}`)
          .set('Authorization', auth(role))
          .expect(200);
        expect(read.body).toHaveProperty('makingChargeRule');
        const variants = await request(f.app.getHttpServer())
          .get(`${root}/${product.id}/variants`)
          .set('Authorization', auth(role))
          .expect(200);
        expect(
          (variants.body as object[]).every((v) => Object.hasOwn(v, 'pricing')),
        ).toBe(true);
      }
    },
  );

  it.each(deniedRoles)(
    '%s cannot create required pricing or submit pricing changes through catalogue routes',
    async (role) => {
      const p = await f.product();
      const variant = p.variants[0]!;
      const path = `${root}/${p.id}`;
      const route = pricingRoot(p.id, variant.id);
      const admin = f.users['ADMIN']!.principal;
      const component = await f.pricing.saveComponent(
        p.id,
        variant.id,
        undefined,
        { componentType: 'STONE', name: 'Ruby', amount: '25' },
        admin,
      );
      const stone = await f.pricing.saveStone(
        p.id,
        variant.id,
        undefined,
        { stoneType: 'Ruby', quantity: 1 },
        admin,
      );
      const before = await f.state();
      await request(f.app.getHttpServer())
        .post(root)
        .set('Authorization', auth(role))
        .send(f.input())
        .expect(403);
      // Omitting the required pricing must not create incomplete records.
      await request(f.app.getHttpServer())
        .post(root)
        .set('Authorization', auth(role))
        .send({ name: 'Incomplete' })
        .expect(403);
      await request(f.app.getHttpServer())
        .post(`${path}/variants`)
        .set('Authorization', auth(role))
        .send(f.input().initialVariant)
        .expect(403);
      for (const payload of [
        { metalCategory: 'GOLD_18K' },
        { makingChargeRule: { method: 'PER_GRAM', chargeValue: '999' } },
        { makingChargeRule: null },
        { initialVariant: f.input().initialVariant },
        {
          variants: {
            update: {
              where: { id: variant.id },
              data: { pricing: { update: { fixedSellingPrice: '1' } } },
            },
          },
        },
        {
          components: [
            { componentType: 'STONE', name: 'Injected', amount: '999' },
          ],
        },
        {
          makingChargeRule: { update: { chargeValue: '999' } },
          name: 'Must roll back',
        },
      ])
        await request(f.app.getHttpServer())
          .patch(path)
          .set('Authorization', auth(role))
          .send(payload)
          .expect(403);
      for (const payload of [
        { pricing: { pricingMode: 'FIXED', fixedSellingPrice: '1' } },
        { pricing: { pricingMode: 'DYNAMIC' } },
        { pricing: null },
        { pricingMode: 'DYNAMIC' },
        { fixedSellingPrice: '1' },
        { netMetalWeight: '99' },
        { weightUnit: 'KILOGRAM' },
        { makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '999' } },
        {
          priceComponents: {
            create: { componentType: 'STONE', name: 'Injected', amount: '999' },
          },
        },
        { components: [] },
        {
          stones: {
            create: {
              stoneType: 'Ruby',
              quantity: 2,
              diamond: { cut: 'Round' },
            },
          },
        },
        {
          product: {
            update: { makingChargeRule: { update: { chargeValue: '999' } } },
          },
        },
      ])
        await request(f.app.getHttpServer())
          .patch(`${path}/variants/${variant.id}`)
          .set('Authorization', auth(role))
          .send(payload)
          .expect(403);
      for (const suffix of [
        '',
        '/preview',
        '/components',
        '/making-charges',
        '/stones',
      ])
        await request(f.app.getHttpServer())
          .get(route + suffix)
          .set('Authorization', auth(role))
          .expect(403);
      await request(f.app.getHttpServer())
        .put(route)
        .set('Authorization', auth(role))
        .send({ pricingMode: 'DYNAMIC' })
        .expect(403);
      await request(f.app.getHttpServer())
        .put(`${route}/making-charges`)
        .set('Authorization', auth(role))
        .send({ method: 'PER_GRAM', chargeValue: '999' })
        .expect(403);
      await request(f.app.getHttpServer())
        .post(`${route}/components`)
        .set('Authorization', auth(role))
        .send({ componentType: 'OTHER', name: 'Injected', amount: '999' })
        .expect(403);
      await request(f.app.getHttpServer())
        .patch(`${route}/components/${component.id}`)
        .set('Authorization', auth(role))
        .send({ amount: '999' })
        .expect(403);
      await request(f.app.getHttpServer())
        .delete(`${route}/components/${component.id}`)
        .set('Authorization', auth(role))
        .expect(403);
      await request(f.app.getHttpServer())
        .post(`${route}/stones`)
        .set('Authorization', auth(role))
        .send({ stoneType: 'Ruby', quantity: 2 })
        .expect(403);
      await request(f.app.getHttpServer())
        .patch(`${route}/stones/${stone.id}`)
        .set('Authorization', auth(role))
        .send({ quantity: 2 })
        .expect(403);
      await request(f.app.getHttpServer())
        .delete(`${route}/stones/${stone.id}`)
        .set('Authorization', auth(role))
        .expect(403);
      expect(await f.state()).toEqual(before);
      await f.pricing.configure(
        p.id,
        variant.id,
        { pricingMode: 'DYNAMIC' },
        admin,
      );
      const dynamic = await f.state();
      await request(f.app.getHttpServer())
        .patch(path)
        .set('Authorization', auth(role))
        .send({ metalCategory: 'GOLD_18K' })
        .expect(403);
      for (const payload of [
        { netMetalWeight: '99' },
        { weightUnit: 'KILOGRAM' },
        { pricing: { pricingMode: 'FIXED', fixedSellingPrice: '1' } },
      ])
        await request(f.app.getHttpServer())
          .patch(`${path}/variants/${variant.id}`)
          .set('Authorization', auth(role))
          .send(payload)
          .expect(403);
      expect(await f.state()).toEqual(dynamic);
    },
  );

  it.each(['ADMIN'])(
    '%s keeps non-pricing catalogue workflows and cannot read pricing in any catalogue response',
    async (role) => {
      const p = await f.product();
      const variant = await f.catalogue.saveVariant(
        p.id,
        undefined,
        { ...f.input().initialVariant, sku: randomUUID() },
        f.users['ADMIN']!.principal,
      );
      const before = await f.state();
      const path = `${root}/${p.id}`;
      const restrictedRole = await f.prisma.role.findUniqueOrThrow({
        where: { code: role },
      });
      const removedGrants = await f.prisma.rolePermission.findMany({
        where: {
          roleId: restrictedRole.id,
          permission: { code: { in: ['pricing.read', 'pricing.update'] } },
        },
      });
      await f.prisma.rolePermission.deleteMany({
        where: {
          roleId: restrictedRole.id,
          permissionId: {
            in: removedGrants.map((grant) => grant.permissionId),
          },
        },
      });
      try {
        const detail = await request(f.app.getHttpServer())
          .get(path)
          .set('Authorization', auth(role))
          .expect(200);
        expect(detail.body).not.toHaveProperty('makingChargeRule');
        expect(detail.body).toHaveProperty('name', p.name);
        expect(
          (detail.body as { variants: object[] }).variants.every(
            (v) => !Object.hasOwn(v, 'pricing'),
          ),
        ).toBe(true);
        const listing = await request(f.app.getHttpServer())
          .get(root)
          .set('Authorization', auth(role))
          .expect(200);
        expect(
          (listing.body as { items: object[] }).items.every(
            (v) => !Object.hasOwn(v, 'makingChargeRule'),
          ),
        ).toBe(true);
        const variants = await request(f.app.getHttpServer())
          .get(`${path}/variants`)
          .set('Authorization', auth(role))
          .expect(200);
        expect(
          (variants.body as object[]).every(
            (v) => !Object.hasOwn(v, 'pricing'),
          ),
        ).toBe(true);
        await request(f.app.getHttpServer())
          .patch(path)
          .set('Authorization', auth(role))
          .send({
            name: 'Edited content',
            description: 'New description',
            status: 'ACTIVE',
            fulfilmentType: 'MADE_TO_ORDER',
            categoryId: f.category.id,
          })
          .expect(200);
        const option = await f.prisma.productOption.create({
          data: {
            productId: p.id,
            name: 'Size',
            values: { create: { value: 'Small' } },
          },
          include: { values: true },
        });
        const changed = await request(f.app.getHttpServer())
          .patch(`${path}/variants/${variant.id}`)
          .set('Authorization', auth(role))
          .send({
            sku: randomUUID(),
            isDefault: true,
            optionValueIds: [option.values[0]!.id],
          })
          .expect(200);
        expect(changed.body).not.toHaveProperty('pricing');
        expect(changed.body).toHaveProperty('isDefault', true);
        await request(f.app.getHttpServer())
          .patch(`${path}/variants/${p.variants[0]!.id}`)
          .set('Authorization', auth(role))
          .send({ isActive: false })
          .expect(200);
        const category = await request(f.app.getHttpServer())
          .post('/api/v1/admin/catalogue/categories')
          .set('Authorization', auth(role))
          .send({ name: 'New category', slug: `category-${randomUUID()}` })
          .expect(201);
        await request(f.app.getHttpServer())
          .patch(
            `/api/v1/admin/catalogue/categories/${(category.body as { id: string }).id}`,
          )
          .set('Authorization', auth(role))
          .send({ description: 'Edited' })
          .expect(200);
        await request(f.app.getHttpServer())
          .get('/api/v1/admin/catalogue/categories')
          .set('Authorization', auth(role))
          .expect(200);
        const media = await request(f.app.getHttpServer())
          .post(`${path}/media/upload`)
          .set('Authorization', auth(role))
          .field('altText', 'Ring')
          .field('displayOrder', '0')
          .field('isPrimary', 'true')
          .attach(
            'file',
            await sharp({
              create: {
                width: 2,
                height: 2,
                channels: 3,
                background: '#ffffff',
              },
            })
              .png()
              .toBuffer(),
            { filename: 'ring.png', contentType: 'image/png' },
          )
          .expect(201);
        const mediaId = (media.body as { id: string }).id;
        await request(f.app.getHttpServer())
          .patch(`${path}/media/${mediaId}`)
          .set('Authorization', auth(role))
          .send({ altText: 'Edited' })
          .expect(200);
        await request(f.app.getHttpServer())
          .get(`${path}/media`)
          .set('Authorization', auth(role))
          .expect(200);
        await request(f.app.getHttpServer())
          .delete(`${path}/media/${mediaId}`)
          .set('Authorization', auth(role))
          .expect(200);
        await request(f.app.getHttpServer())
          .post(`${path}/archive`)
          .set('Authorization', auth(role))
          .expect(201);
        const after = await f.state();
        for (const key of [
          'pricing',
          'making',
          'components',
          'stones',
          'diamonds',
        ] as const)
          expect(after[key]).toEqual(before[key]);
      } finally {
        await f.prisma.rolePermission.createMany({
          data: removedGrants.map(({ roleId, permissionId }) => ({
            roleId,
            permissionId,
          })),
        });
      }
    },
  );

  it.each(['SUPER_ADMIN', 'ADMIN'])(
    '%s retains all Admin Pricing operations',
    async (role) => {
      const p = await f.product();
      const route = pricingRoot(p.id, p.variants[0]!.id);
      await request(f.app.getHttpServer())
        .put(route)
        .set('Authorization', auth(role))
        .send({
          pricingMode: 'DYNAMIC',
          makingChargeRule: { method: 'PER_GRAM', chargeValue: '12' },
          expectedMakingChargeVersion: (
            await f.pricing.get(p.id, p.variants[0]!.id)
          ).makingChargeVersion,
          components: [{ componentType: 'STONE', name: 'Ruby', amount: '25' }],
        })
        .expect(200);
      for (const suffix of [
        '',
        '/preview',
        '/components',
        '/making-charges',
        '/stones',
      ])
        await request(f.app.getHttpServer())
          .get(route + suffix)
          .set('Authorization', auth(role))
          .expect(200);
      await request(f.app.getHttpServer())
        .put(`${route}/making-charges`)
        .set('Authorization', auth(role))
        .send({
          method: 'FIXED_PER_PIECE',
          chargeValue: '30',
          expectedMakingChargeVersion: (
            await f.pricing.get(p.id, p.variants[0]!.id)
          ).makingChargeVersion,
        })
        .expect(200);
      const component = await request(f.app.getHttpServer())
        .post(`${route}/components`)
        .set('Authorization', auth(role))
        .send({ componentType: 'OTHER', name: 'Other', amount: '5' })
        .expect(201);
      const componentId = (component.body as { id: string }).id;
      await request(f.app.getHttpServer())
        .patch(`${route}/components/${componentId}`)
        .set('Authorization', auth(role))
        .send({ amount: '6' })
        .expect(200);
      await request(f.app.getHttpServer())
        .delete(`${route}/components/${componentId}`)
        .set('Authorization', auth(role))
        .expect(200);
      const stone = await request(f.app.getHttpServer())
        .post(`${route}/stones`)
        .set('Authorization', auth(role))
        .send({ stoneType: 'Ruby', quantity: 1 })
        .expect(201);
      const stoneId = (stone.body as { id: string }).id;
      await request(f.app.getHttpServer())
        .patch(`${route}/stones/${stoneId}`)
        .set('Authorization', auth(role))
        .send({ quantity: 2 })
        .expect(200);
      await request(f.app.getHttpServer())
        .delete(`${route}/stones/${stoneId}`)
        .set('Authorization', auth(role))
        .expect(200);
      await request(f.app.getHttpServer())
        .put(route)
        .set('Authorization', auth(role))
        .send({ pricingMode: 'FIXED', fixedSellingPrice: '1500.1234' })
        .expect(200);
    },
  );

  it('unrelated and multiple roles cannot borrow pricing grants; authorized roles cannot borrow a revoked grant', async () => {
    const p = await f.product();
    const adminRole = await f.prisma.role.findUniqueOrThrow({
      where: { code: 'ADMIN' },
    });
    const otherRole = await f.prisma.role.findUniqueOrThrow({
      where: { code: 'CATALOGUE_MANAGER' },
    });
    const permissions = await f.prisma.permission.findMany({
      where: { code: { in: ['pricing.read', 'pricing.update'] } },
    });
    const mixed = await f.staff(['ADMIN', 'CATALOGUE_MANAGER']);
    try {
      await f.prisma.rolePermission.createMany({
        data: permissions.map((v) => ({
          roleId: otherRole.id,
          permissionId: v.id,
        })),
      });
      await f.prisma.rolePermission.deleteMany({
        where: {
          roleId: adminRole.id,
          permissionId: { in: permissions.map((v) => v.id) },
        },
      });
      const before = await f.state();
      for (const token of [
        f.users['CATALOGUE_MANAGER']!.token,
        f.users['MULTIPLE']!.token,
        mixed.token,
      ]) {
        const authorization = `Bearer ${token}`;
        await request(f.app.getHttpServer())
          .post(root)
          .set('Authorization', authorization)
          .send(f.input())
          .expect(403);
        await request(f.app.getHttpServer())
          .post(`${root}/${p.id}/variants`)
          .set('Authorization', authorization)
          .send(f.input().initialVariant)
          .expect(403);
        await request(f.app.getHttpServer())
          .patch(`${root}/${p.id}`)
          .set('Authorization', authorization)
          .send({ metalCategory: 'GOLD_18K' })
          .expect(403);
        await request(f.app.getHttpServer())
          .patch(`${root}/${p.id}/variants/${p.variants[0]!.id}`)
          .set('Authorization', authorization)
          .send({ netMetalWeight: '10' })
          .expect(403);
        const detail = await request(f.app.getHttpServer())
          .get(`${root}/${p.id}`)
          .set('Authorization', authorization)
          .expect(token === mixed.token ? 200 : 403);
        if (token === mixed.token) {
          expect(detail.body).not.toHaveProperty('makingChargeRule');
          expect(
            (detail.body as { variants: object[] }).variants[0],
          ).not.toHaveProperty('pricing');
        }
        await request(f.app.getHttpServer())
          .get(pricingRoot(p.id, p.variants[0]!.id))
          .set('Authorization', authorization)
          .expect(403);
        await request(f.app.getHttpServer())
          .put(pricingRoot(p.id, p.variants[0]!.id))
          .set('Authorization', authorization)
          .send({ pricingMode: 'DYNAMIC' })
          .expect(403);
      }
      expect(await f.state()).toEqual(before);
    } finally {
      await f.prisma.rolePermission.deleteMany({
        where: {
          roleId: otherRole.id,
          permissionId: { in: permissions.map((v) => v.id) },
        },
      });
      await f.prisma.rolePermission.createMany({
        data: permissions.map((v) => ({
          roleId: adminRole.id,
          permissionId: v.id,
        })),
      });
    }
  });

  it('ignores client role headers and even validly signed JWT role/permission claims', async () => {
    const original = f.users['CATALOGUE_MANAGER']!.token;
    const [header, payload] = original.split('.') as [string, string, string];
    const claims = {
      ...(JSON.parse(Buffer.from(payload, 'base64url').toString()) as object),
      roleCodes: ['SUPER_ADMIN'],
      roles: ['ADMIN'],
      permissions: ['pricing.read', 'pricing.update'],
    };
    const unsigned = `${header}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
    const forgedClaims = `${unsigned}.${createHmac('sha256', authorizationConfig.JWT_ACCESS_SECRET).update(unsigned).digest('base64url')}`;
    const before = await f.state();
    for (const token of [original, forgedClaims])
      await request(f.app.getHttpServer())
        .post(root)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Role', 'SUPER_ADMIN')
        .set('X-Permissions', 'pricing.update')
        .send({ ...f.input(), roleCodes: ['ADMIN'] })
        .expect(403);
    expect(await f.state()).toEqual(before);
  });

  it('checks live role removal and rejects revoked or expired sessions', async () => {
    for (const change of ['role', 'revoked', 'expired']) {
      const user = await f.staff(['ADMIN', 'CATALOGUE_MANAGER']);
      if (change === 'role') {
        const role = await f.prisma.role.findUniqueOrThrow({
          where: { code: 'ADMIN' },
        });
        await f.prisma.adminUserRole.delete({
          where: {
            adminUserId_roleId: { adminUserId: user.user.id, roleId: role.id },
          },
        });
      } else {
        await f.prisma.authSession.update({
          where: { id: user.session.id },
          data:
            change === 'revoked'
              ? { revokedAt: new Date() }
              : {
                  createdAt: new Date(Date.now() - 7200000),
                  expiresAt: new Date(Date.now() - 3600000),
                },
        });
      }
      await request(f.app.getHttpServer())
        .post(root)
        .set('Authorization', `Bearer ${user.token}`)
        .send(f.input())
        .expect(change === 'role' ? 403 : 401);
    }
    await request(f.app.getHttpServer()).post(root).send(f.input()).expect(401);
  });

  it('preserves variant ownership checks for non-pricing and pricing fields', async () => {
    const a = await f.product();
    const b = await f.product();
    const before = await f.state();
    for (const [role, payload] of [
      ['ADMIN', { sku: 'Wrong owner' }],
      ['ADMIN', { netMetalWeight: '7' }],
    ] as const)
      await request(f.app.getHttpServer())
        .patch(`${root}/${a.id}/variants/${b.variants[0]!.id}`)
        .set('Authorization', auth(role))
        .send(payload)
        .expect(404);
    expect(await f.state()).toEqual(before);
  });

  it('rejects pricing relation injection on category, media and archive operations', async () => {
    const p = await f.product();
    const media = await f.catalogue.saveMedia(
      p.id,
      undefined,
      {
        mediaUrl: '/media/boundary.jpg',
        altText: 'Boundary',
        displayOrder: 0,
      },
      f.users['ADMIN']!.principal,
    );
    const before = await f.state();
    const rule = { update: { chargeValue: '999' } };
    await request(f.app.getHttpServer())
      .patch(`/api/v1/admin/catalogue/categories/${f.category.id}`)
      .set('Authorization', auth('CATALOGUE_MANAGER'))
      .send({
        products: {
          update: { where: { id: p.id }, data: { makingChargeRule: rule } },
        },
      })
      .expect(403);
    await request(f.app.getHttpServer())
      .patch(`${root}/${p.id}/media/${media.id}`)
      .set('Authorization', auth('CATALOGUE_MANAGER'))
      .send({ product: { update: { makingChargeRule: rule } } })
      .expect(403);
    await request(f.app.getHttpServer())
      .post(`${root}/${p.id}/archive`)
      .set('Authorization', auth('CATALOGUE_MANAGER'))
      .send({ makingChargeRule: rule })
      .expect(403);
    expect(await f.state()).toEqual(before);
  });
});
