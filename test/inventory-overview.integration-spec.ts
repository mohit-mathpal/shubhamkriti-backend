import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  AccessGuardService,
  AdminAuthGuard,
  PermissionGuard,
} from '../src/features/auth/auth.guards.js';
import { InventoryController } from '../src/features/inventory/inventory.controller.js';
import { ListInventoryDto } from '../src/features/inventory/inventory.dto.js';
import { InventoryService } from '../src/features/inventory/inventory.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  catalogueAuthorizationFixture,
  type CatalogueAuthorizationFixture,
} from './helpers/catalogue-authorization.js';

describe('Inventory overview with real PostgreSQL and live staff guards', () => {
  let f: CatalogueAuthorizationFixture;
  let app: INestApplication;
  let service: InventoryService;
  let trackedId: string;
  let emptyId: string;
  let missingId: string;
  let madeId: string;
  let productId: string;
  const base = '/api/v1/admin/inventory';
  const query = (input: Partial<ListInventoryDto> = {}) =>
    Object.assign(new ListInventoryDto(), input);
  const auth = () => `Bearer ${f.users['ADMIN']!.token}`;
  const state = async () => ({
    inventory: await f.prisma.inventory.findMany({ orderBy: { id: 'asc' } }),
    movements: await f.prisma.inventoryMovement.findMany({
      orderBy: { id: 'asc' },
    }),
    reservations: await f.prisma.inventoryReservation.findMany({
      orderBy: { id: 'asc' },
    }),
  });
  beforeAll(async () => {
    f = await catalogueAuthorizationFixture();
    const module = await Test.createTestingModule({
      controllers: [InventoryController],
      providers: [
        InventoryService,
        AdminAuthGuard,
        PermissionGuard,
        { provide: PrismaService, useValue: f.prisma },
        { provide: AccessGuardService, useValue: f.access },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        transformOptions: { enableImplicitConversion: true },
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
    service = module.get(InventoryService);
    const actor = f.users['ADMIN']!.principal;
    const original = f.input();
    const input = {
      ...original,
      name: 'Overview rings',
      initialVariant: { ...original.initialVariant, sku: 'OV-A' },
    };
    const product = await f.catalogue.createProduct(input, actor);
    productId = product.id;
    trackedId = product.variants[0]!.id;
    emptyId = (
      await f.catalogue.saveVariant(
        product.id,
        undefined,
        { ...input.initialVariant, sku: 'OV-B' },
        actor,
      )
    ).id;
    missingId = (
      await f.catalogue.saveVariant(
        product.id,
        undefined,
        { ...input.initialVariant, sku: 'OV-C', isActive: false },
        actor,
      )
    ).id;
    const made = {
      ...f.input(),
      fulfilmentType: 'MADE_TO_ORDER' as const,
      initialVariant: { ...input.initialVariant, sku: 'OV-D' },
    };
    madeId = (await f.catalogue.createProduct(made, actor)).variants[0]!.id;
    await service.stockIn(trackedId, 5);
    await service.createInventory(emptyId);
    await service.reserve({
      variantId: trackedId,
      quantity: 2,
      referenceType: 'TEST',
      expiresAt: new Date(Date.now() + 600000),
    });
  }, 120000);
  afterAll(async () => {
    await app?.close();
    await f?.close();
  });

  it('reuses the balance calculation and identifies null balances without mutation', async () => {
    const before = await state();
    const page = await service.listOverview(query());
    expect(page.total).toBe(4);
    expect(page.items.map((item) => item.variant.sku)).toEqual([
      'OV-A',
      'OV-B',
      'OV-C',
      'OV-D',
    ]);
    expect(page.items.map((item) => item.stockStatus)).toEqual([
      'IN_STOCK',
      'OUT_OF_STOCK',
      'NOT_INITIALIZED',
      'NOT_TRACKED',
    ]);
    expect(page.items[0]!.inventory).toEqual(
      await service.getBalance(trackedId),
    );
    expect(page.items[0]!.inventory).toMatchObject({
      quantityOnHand: 5,
      quantityReserved: 2,
      availableQuantity: 3,
    });
    for (const id of [trackedId, emptyId, missingId, madeId])
      await service.getOverview(id);
    for (let i = 0; i < 3; i++)
      await request(app.getHttpServer())
        .get(base)
        .set('Authorization', auth())
        .expect(200);
    expect(await state()).toEqual(before);
  });
  it.each([
    'IN_STOCK',
    'OUT_OF_STOCK',
    'NOT_INITIALIZED',
    'NOT_TRACKED',
  ] as const)('filters %s before pagination and count', async (stockStatus) => {
    const page = await service.listOverview(query({ stockStatus, limit: 1 }));
    expect(page.total).toBe(1);
    expect(page.items[0]!.stockStatus).toBe(stockStatus);
  });
  it('searches SKU and products, combines filters and paginates variants', async () => {
    expect((await service.listOverview(query({ search: 'ov-a' }))).total).toBe(
      1,
    );
    expect(
      (await service.listOverview(query({ search: 'overview RINGS' }))).total,
    ).toBe(3);
    expect(
      (
        await service.listOverview(
          query({
            search: 'ov-',
            isActive: false,
            status: 'DRAFT',
            fulfilmentType: 'READY_TO_SHIP',
          }),
        )
      ).items[0]!.variant.id,
    ).toBe(missingId);
    expect(
      (await service.listOverview(query({ page: 2, limit: 1 }))).items[0]!
        .variant.id,
    ).toBe(emptyId);
    expect(
      await service.listOverview(query({ page: 10, limit: 1 })),
    ).toMatchObject({ items: [], total: 4, page: 10, limit: 1 });
    expect(
      (await service.listOverview(query({ search: 'no-match' }))).total,
    ).toBe(0);
  });
  it('keeps unpublished/inactive stock visible and does not leak private balances publicly', async () => {
    const actor = f.users['ADMIN']!.principal;
    await f.catalogue.updateProduct(productId, { status: 'ACTIVE' }, actor);
    const result = await request(f.app.getHttpServer())
      .get(
        `/api/v1/catalogue/products/${(await service.getOverview(trackedId)).product.slug}`,
      )
      .expect(200);
    expect(JSON.stringify(result.body)).not.toMatch(
      /quantityOnHand|quantityReserved|referenceId|actorStaffId/,
    );
    expect(
      result.body.variants.find((v: { id: string }) => v.id === trackedId)
        .availability.availableQuantity,
    ).toBe(3);
    await f.catalogue.archiveProduct(productId, actor);
    expect(
      (await service.listOverview(query({ status: 'ARCHIVED' }))).total,
    ).toBe(3);
  });
  it('enforces live permissions, approved roles, session revocation and missing variants', async () => {
    await request(app.getHttpServer()).get(base).expect(401);
    await request(app.getHttpServer())
      .get(base)
      .set('Authorization', `Bearer ${f.users['INVENTORY_MANAGER']!.token}`)
      .expect(403);
    await request(app.getHttpServer())
      .get(`${base}/variants/${randomUUID()}`)
      .set('Authorization', auth())
      .expect(404);
    const permission = await f.prisma.permission.findUniqueOrThrow({
      where: { code: 'inventory.read' },
    });
    const role = await f.prisma.role.findUniqueOrThrow({
      where: { code: 'ADMIN' },
    });
    await f.prisma.rolePermission.delete({
      where: {
        roleId_permissionId: { roleId: role.id, permissionId: permission.id },
      },
    });
    try {
      await request(app.getHttpServer())
        .get(base)
        .set('Authorization', auth())
        .expect(403);
    } finally {
      await f.prisma.rolePermission.create({
        data: { roleId: role.id, permissionId: permission.id },
      });
    }
    const user = await f.staff(['ADMIN']);
    await f.prisma.authSession.update({
      where: { id: user.session.id },
      data: { revokedAt: new Date() },
    });
    await request(app.getHttpServer())
      .get(base)
      .set('Authorization', `Bearer ${user.token}`)
      .expect(401);
  });
});
