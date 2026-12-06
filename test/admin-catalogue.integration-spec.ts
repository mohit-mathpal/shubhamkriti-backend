import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { Client } from 'pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CatalogueService } from '../src/features/catalogue/catalogue.service.js';
import { AuditService } from '../src/features/auth/audit.service.js';
import { InventoryService } from '../src/features/inventory/inventory.service.js';
import type { AuthenticatedPrincipal } from '../src/features/auth/auth.types.js';
import { syncRbacDefinitions } from '../src/features/auth/rbac-seed.js';
import { AccessGuardService } from '../src/features/auth/auth.guards.js';
import { TokenService } from '../src/features/auth/token.service.js';
import { ConfigService } from '@nestjs/config';
import {
  ListProductsDto,
  type ProductDto,
} from '../src/features/catalogue/catalogue.dto.js';

let admin: Client;
let db: Client;
let prisma: PrismaClient;
let catalogue: CatalogueService;
let actor: AuthenticatedPrincipal;
let categoryId: string;
const databaseName = `phase4a_${randomUUID().replaceAll('-', '')}`;
const productInput = (): ProductDto => ({
  categoryId,
  jewelleryGroupIds: ['00000000-0000-4000-8000-000000000002'],
  name: 'Silver ring',
  slug: `ring-${randomUUID()}`,
  description: 'Ring',
  metalCategory: 'SILVER',
  fulfilmentType: 'READY_TO_SHIP',
  initialVariant: {
    sku: randomUUID(),
    netMetalWeight: '2.5',
    weightUnit: 'GRAM',
    pricing: { pricingMode: 'FIXED', fixedSellingPrice: '1000' },
  },
  makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '0' },
});

beforeAll(async () => {
  const url = new URL(process.env.TEST_POSTGRES_ADMIN_URL ?? '');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    throw new Error('Only loopback databases permitted');
  admin = new Client({ connectionString: url.toString() });
  await admin.connect();
  const version = await admin.query<{ server_version_num: string }>(
    'SHOW server_version_num',
  );
  if (
    Number(version.rows[0]!.server_version_num) < 180000 ||
    Number(version.rows[0]!.server_version_num) >= 190000
  )
    throw new Error('PostgreSQL 18 required');
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  url.pathname = `/${databaseName}`;
  db = new Client({ connectionString: url.toString() });
  await db.connect();
  const root = new URL('../prisma/migrations/', import.meta.url);
  for (const entry of (await readdir(root, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort())
    await db.query(
      await readFile(new URL(`${entry}/migration.sql`, root), 'utf8'),
    );
  prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: url.toString() }),
  });
  await syncRbacDefinitions(prisma);
  const role = await prisma.role.findUniqueOrThrow({
    where: { code: 'ADMIN' },
  });
  const staff = await prisma.adminUser.create({
    data: {
      email: 'catalogue@test.local',
      name: 'Catalogue tester',
      passwordHash: 'unused',
      roles: { create: { roleId: role.id } },
    },
  });
  const session = await prisma.authSession.create({
    data: {
      subjectType: 'ADMIN',
      adminUserId: staff.id,
      refreshTokenHash: Buffer.alloc(32, 1),
      tokenFamilyId: randomUUID(),
      expiresAt: new Date(Date.now() + 60000),
    },
  });
  const identity = {
    subjectId: staff.id,
    subjectType: 'ADMIN',
    sessionId: session.id,
  };
  const service = prisma as unknown as PrismaService;
  const tokens = new TokenService(
    new ConfigService({
      JWT_ACCESS_SECRET: 'catalogue-tests-secret-at-least-32-characters',
      JWT_ISSUER: 'catalogue-tests',
      JWT_AUDIENCE: 'catalogue-tests',
      ACCESS_TOKEN_TTL_SECONDS: 900,
    }),
  );
  actor = await new AccessGuardService(service, tokens).authenticate(
    {
      headers: {
        authorization: `Bearer ${tokens.createAccessToken({ ...identity, subjectType: 'ADMIN' })}`,
      },
    } as Parameters<AccessGuardService['authenticate']>[0],
    'ADMIN',
  );
  catalogue = new CatalogueService(service, new AuditService(service));
  categoryId = (
    await catalogue.saveCategory(
      undefined,
      { name: 'Rings', slug: 'rings' },
      actor,
    )
  ).id;
});
afterAll(async () => {
  await prisma?.$disconnect();
  await db?.end();
  if (admin) {
    await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin.end();
  }
});

describe('admin catalogue PostgreSQL operations', () => {
  it('rolls back catalogue mutations when the audit event cannot be recorded', async () => {
    const input = productInput();
    await expect(
      catalogue.createProduct(input, { ...actor, sessionId: randomUUID() }),
    ).rejects.toThrow();
    expect(await prisma.product.count({ where: { slug: input.slug } })).toBe(0);
  });
  it('creates a complete product and atomic audit event', async () => {
    const product = await catalogue.createProduct(productInput(), actor);
    expect(product.variants).toHaveLength(1);
    expect(product.variants[0]!.isDefault).toBe(true);
    expect(
      await prisma.authAuditEvent.count({
        where: { targetId: product.id, eventType: 'catalogue.product.created' },
      }),
    ).toBe(1);
    expect((await catalogue.getProduct(product.id)).id).toBe(product.id);
  });
  it('creates separately stocked Indian sizes with diamond carat weight', async () => {
    const input = productInput();
    input.jewelleryGroupIds = ['00000000-0000-4000-8000-000000000003'];
    input.ringSizes = [12, 14];
    input.initialVariant.initialQuantity = 2;
    input.initialVariant.catalogueStone = {
      stoneType: 'Diamond',
      totalStoneWeight: '0.25',
    };
    const product = await catalogue.createProduct(input, actor);
    expect(product.variants).toHaveLength(2);
    const first = product.variants.find(({ isDefault }) => isDefault)!;
    const second = product.variants.find(({ isDefault }) => !isDefault)!;
    const sizes = product.options.find(
      ({ name }) => name === 'Ring size (India)',
    )!;
    expect(first.inventory?.quantityOnHand).toBe(2);
    expect(second.inventory).toBeNull();
    expect(second.sku).toBe(`${first.sku}-14`);
    expect(
      [first, second].map(
        (variant) =>
          sizes.values.find(({ id }) =>
            variant.optionSelections.some(
              ({ optionValueId }) => id === optionValueId,
            ),
          )?.value,
      ),
    ).toEqual(['12', '14']);
    const baseStone = await prisma.variantStone.findFirstOrThrow({
      where: { variantId: first.id, isCatalogueStone: true },
    });
    expect(baseStone.totalStoneWeight?.toString()).toBe('0.25');
    expect(baseStone.quantity).toBeNull();
    await catalogue.saveVariant(
      product.id,
      second.id,
      {
        optionValueIds: [],
        catalogueStone: { stoneType: 'Ruby', totalStoneWeight: '0.3' },
      },
      actor,
    );
    const edited = await catalogue.getProduct(product.id);
    const editedSecond = edited.variants.find(({ id }) => id === second.id)!;
    const ruby = edited.options
      .find(({ name }) => name === 'Birthstone')
      ?.values.find(({ value }) => value === 'Ruby');
    expect(editedSecond.optionSelections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ optionId: sizes.id }),
        expect.objectContaining({ optionValueId: ruby?.id }),
      ]),
    );
    expect(editedSecond.stones[0]?.stoneType).toBe('Ruby');
  });
  it('updates details, filters and paginates by SKU, category, status, metal and fulfilment', async () => {
    const input = productInput();
    const product = await catalogue.createProduct(input, actor);
    await catalogue.updateProduct(
      product.id,
      { name: 'Updated ring', status: 'ACTIVE' },
      actor,
    );
    const query = Object.assign(new ListProductsDto(), {
      search: input.initialVariant.sku,
      categoryId,
      status: 'ACTIVE',
      metalCategory: 'SILVER',
      fulfilmentType: 'READY_TO_SHIP',
      limit: 1,
    });
    expect(await catalogue.listProducts(query)).toMatchObject({
      total: 1,
      page: 1,
      limit: 1,
      items: [{ id: product.id, name: 'Updated ring' }],
    });
    expect(
      (await catalogue.listProducts({ ...query, page: 2 })).items,
    ).toHaveLength(0);
  });
  it('archives while preserving order and inventory references and status history', async () => {
    const product = await catalogue.createProduct(productInput(), actor);
    const variant = product.variants[0]!;
    const inventory = await new InventoryService(
      prisma as unknown as PrismaService,
    ).stockIn(variant.id, 1);
    const movement = await prisma.inventoryMovement.findFirstOrThrow({
      where: { inventoryId: inventory.id },
    });
    const customer = await prisma.customer.create({
      data: { firstName: 'Test', lastName: 'Customer' },
    });
    const cart = await prisma.cart.create({
      data: {
        customerId: customer.id,
        expiresAt: new Date(Date.now() + 3600000),
      },
    });
    const order = await prisma.order.create({
      data: {
        cartId: cart.id,
        customerId: customer.id,
        recipientName: 'Test Customer',
        phone: '+919876543210',
        fulfilmentMethod: 'SHOWROOM_PICKUP',
        subtotal: '1000',
        total: '1000',
        idempotencyKey: randomUUID(),
        idempotencyRequestHash: Buffer.alloc(32, 3),
        expiresAt: new Date(Date.now() + 3600000),
        items: {
          create: {
            productId: product.id,
            variantId: variant.id,
            productName: product.name,
            sku: variant.sku,
            variantDisplay: {},
            metalCategory: product.metalCategory,
            netMetalWeight: variant.netMetalWeight,
            weightUnit: variant.weightUnit,
            fulfilmentType: product.fulfilmentType,
            quantity: 1,
            unitPrice: '1000',
            lineTotal: '1000',
            pricingBreakdown: {},
          },
        },
      },
      include: { items: true },
    });
    await catalogue.archiveProduct(product.id, actor);
    expect(
      (await prisma.productVariant.findUnique({ where: { id: variant.id } }))
        ?.productId,
    ).toBe(product.id);
    expect(
      await prisma.orderItem.findUnique({ where: { id: order.items[0]!.id } }),
    ).toMatchObject({ productId: product.id, variantId: variant.id });
    expect(
      await prisma.inventoryMovement.findUnique({ where: { id: movement.id } }),
    ).not.toBeNull();
    expect(
      await prisma.productStatusHistory.count({
        where: { productId: product.id, newStatus: 'ARCHIVED' },
      }),
    ).toBe(1);
    expect(
      (
        await catalogue.listProducts(
          Object.assign(new ListProductsDto(), {
            status: 'ARCHIVED',
            search: product.slug,
          }),
        )
      ).total,
    ).toBe(1);
    await expect(
      catalogue.updateProduct(product.id, { name: 'No' }, actor),
    ).rejects.toThrow('Archived');
  });
  it('rejects duplicate category slugs, cycles and unsafe deactivation', async () => {
    await expect(
      catalogue.saveCategory(
        undefined,
        { name: 'Other', slug: 'rings' },
        actor,
      ),
    ).rejects.toThrow('conflicts');
    const child = await catalogue.saveCategory(
      undefined,
      { name: 'Child', slug: 'child', parentId: categoryId },
      actor,
    );
    await expect(
      catalogue.saveCategory(categoryId, { parentId: child.id }, actor),
    ).rejects.toThrow('Circular');
    await expect(
      catalogue.saveCategory(categoryId, { status: 'INACTIVE' }, actor),
    ).rejects.toThrow('products or active children');
    expect((await catalogue.getCategory(child.id)).parentId).toBe(categoryId);
    expect((await catalogue.listCategories()).length).toBeGreaterThan(1);
  });
  it('serializes concurrent hierarchy changes so one cycle attempt fails', async () => {
    const a = await catalogue.saveCategory(
      undefined,
      { name: 'A', slug: 'a' },
      actor,
    );
    const b = await catalogue.saveCategory(
      undefined,
      { name: 'B', slug: 'b' },
      actor,
    );
    const results = await Promise.allSettled([
      catalogue.saveCategory(a.id, { parentId: b.id }, actor),
      catalogue.saveCategory(b.id, { parentId: a.id }, actor),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
  it('manages variants, options and concurrent default selection without deleting inventory', async () => {
    const product = await catalogue.createProduct(productInput(), actor);
    const option = await prisma.productOption.create({
      data: {
        productId: product.id,
        name: 'Size',
        values: { create: { value: 'Small' } },
      },
      include: { values: true },
    });
    const input = {
      ...productInput().initialVariant,
      optionValueIds: [option.values[0]!.id],
    };
    const variant = await catalogue.saveVariant(
      product.id,
      undefined,
      input,
      actor,
    );
    await catalogue.saveVariant(
      product.id,
      variant.id,
      { isDefault: true },
      actor,
    );
    await expect(
      catalogue.saveVariant(product.id, variant.id, { isActive: false }, actor),
    ).rejects.toThrow('default');
    await catalogue.saveVariant(
      product.id,
      product.variants[0]!.id,
      { isDefault: true },
      actor,
    );
    await catalogue.saveVariant(
      product.id,
      variant.id,
      { isActive: false },
      actor,
    );
    expect(
      (await catalogue.listVariants(product.id)).find(
        (v) => v.id === variant.id,
      )?.isActive,
    ).toBe(false);
    await expect(
      catalogue.saveVariant(
        product.id,
        undefined,
        { ...input, sku: randomUUID(), netMetalWeight: '0' },
        actor,
      ),
    ).rejects.toThrow('positive');
    const other = await catalogue.createProduct(productInput(), actor);
    await expect(
      catalogue.saveVariant(
        other.id,
        undefined,
        { ...input, sku: randomUUID() },
        actor,
      ),
    ).rejects.toThrow('belonging');
    await expect(
      catalogue.saveVariant(other.id, variant.id, { sku: 'bad' }, actor),
    ).rejects.toThrow('not found');
    await Promise.all([
      catalogue.saveVariant(
        product.id,
        variant.id,
        { isActive: true, isDefault: true },
        actor,
      ),
      catalogue.saveVariant(
        product.id,
        product.variants[0]!.id,
        { isDefault: true },
        actor,
      ),
    ]);
    expect(
      (await catalogue.listVariants(product.id)).filter((v) => v.isDefault),
    ).toHaveLength(1);
  });
  it('manages media ordering, primary selection, safe removal and uniqueness', async () => {
    const product = await catalogue.createProduct(productInput(), actor);
    const first = await catalogue.saveMedia(
      product.id,
      undefined,
      {
        mediaUrl: '/media/ring.jpg',
        altText: 'Ring',
        displayOrder: 0,
        isPrimary: true,
      },
      actor,
    );
    const second = await catalogue.saveMedia(
      product.id,
      undefined,
      { mediaUrl: '/media/ring-back.png', altText: 'Back', displayOrder: 1 },
      actor,
    );
    await expect(
      catalogue.saveMedia(
        product.id,
        undefined,
        {
          mediaUrl: '/media/conflict.jpg',
          altText: 'Conflict',
          displayOrder: 1,
          isPrimary: true,
        },
        actor,
      ),
    ).rejects.toThrow('conflicts');
    expect(
      (await catalogue.listMedia(product.id)).find((m) => m.id === first.id)
        ?.isPrimary,
    ).toBe(true);
    await catalogue.saveMedia(
      product.id,
      second.id,
      { displayOrder: 2, altText: 'Updated' },
      actor,
    );
    await Promise.all([
      catalogue.saveMedia(product.id, first.id, { isPrimary: true }, actor),
      catalogue.saveMedia(product.id, second.id, { isPrimary: true }, actor),
    ]);
    expect(
      (await catalogue.listMedia(product.id)).filter((m) => m.isPrimary),
    ).toHaveLength(1);
    await catalogue.removeMedia(product.id, second.id, actor);
    expect(await catalogue.listMedia(product.id)).toMatchObject([
      { id: first.id, isPrimary: true },
    ]);
  });
  it('rolls back products on duplicate SKU and rejects invalid pricing', async () => {
    const input = productInput();
    await catalogue.createProduct(input, actor);
    await expect(
      catalogue.createProduct({ ...input, slug: 'duplicate-sku' }, actor),
    ).rejects.toThrow(
      `SKU ${input.initialVariant.sku} is already in use. Enter a different SKU.`,
    );
    expect(
      await prisma.product.count({ where: { slug: 'duplicate-sku' } }),
    ).toBe(0);
    await expect(
      catalogue.createProduct(
        {
          ...productInput(),
          initialVariant: {
            ...input.initialVariant,
            sku: randomUUID(),
            pricing: { pricingMode: 'DYNAMIC', fixedSellingPrice: '50' },
          },
        },
        actor,
      ),
    ).rejects.toThrow('Dynamic');
  });
  it('retains a variant SKU and rejects another product SKU without changing either record', async () => {
    const first = await catalogue.createProduct(productInput(), actor);
    const second = await catalogue.createProduct(productInput(), actor);
    const variant = first.variants[0]!;
    const other = second.variants[0]!;
    expect(
      await catalogue.saveVariant(
        first.id,
        variant.id,
        { sku: variant.sku },
        actor,
      ),
    ).toMatchObject({ id: variant.id, sku: variant.sku });
    const error = await catalogue
      .saveVariant(first.id, variant.id, { sku: other.sku }, actor)
      .catch((e: unknown) => e);
    expect(
      (error as import('@nestjs/common').ConflictException).getResponse(),
    ).toMatchObject({
      statusCode: 409,
      fieldErrors: {
        sku: `SKU ${other.sku} is already in use. Enter a different SKU.`,
      },
    });
    expect(
      await prisma.productVariant.findUnique({ where: { id: variant.id } }),
    ).toMatchObject({ sku: variant.sku });
    expect(
      await prisma.productVariant.findUnique({ where: { id: other.id } }),
    ).toMatchObject({ sku: other.sku });
    await expect(
      catalogue.saveVariant(
        first.id,
        undefined,
        Object.assign(productInput().initialVariant, { sku: other.sku }),
        actor,
      ),
    ).rejects.toThrow(`SKU ${other.sku} is already in use.`);
  });
  it('generates unique slugs for simultaneous same-name creations and retains them after renaming', async () => {
    const name = `Automatic Ring ${randomUUID()}`;
    const [first, second] = await Promise.all([
      catalogue.createProduct(
        Object.assign(productInput(), { name, slug: undefined }),
        actor,
      ),
      catalogue.createProduct(
        Object.assign(productInput(), { name, slug: undefined }),
        actor,
      ),
    ]);
    const base = name.toLowerCase().replaceAll(' ', '-');
    expect(new Set([first.slug, second.slug])).toEqual(
      new Set([base, `${base}-2`]),
    );
    await catalogue.updateProduct(first.id, { name: 'Renamed ring' }, actor);
    expect((await catalogue.getProduct(first.id)).slug).toBe(first.slug);
  });
});
