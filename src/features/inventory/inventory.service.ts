import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type {
  AdjustInventoryDto,
  ListInventoryMovementsDto,
  ListInventoryDto,
  InventoryStockStatus,
} from './inventory.dto.js';
import { MAX_INVENTORY_QUANTITY } from './inventory.dto.js';

const overviewSelect = {
  id: true,
  sku: true,
  isActive: true,
  inventory: true,
  product: {
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      fulfilmentType: true,
    },
  },
} satisfies Prisma.ProductVariantSelect;
type OverviewRecord = Prisma.ProductVariantGetPayload<{
  select: typeof overviewSelect;
}>;

type InventoryTransaction = Prisma.TransactionClient;
type StockInMovement = 'STOCK_IN' | 'ADJUSTMENT_IN';
type StockOutMovement = 'STOCK_OUT' | 'ADJUSTMENT_OUT' | 'SALE';
type ReleaseStatus = 'RELEASED' | 'EXPIRED';

interface LockedInventoryRow {
  id: string;
  variantId: string;
  quantityOnHand: number;
  quantityReserved: number;
  createdAt: Date;
  updatedAt: Date;
}

interface LockedReservationRow {
  id: string;
  inventoryId: string;
  quantity: number;
  status: 'ACTIVE' | 'RELEASED' | 'CONSUMED' | 'EXPIRED';
  referenceType: string;
  referenceId: string | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  releasedAt: Date | null;
  isExpired: boolean;
}

export interface InventoryBalance {
  id: string;
  variantId: string;
  quantityOnHand: number;
  quantityReserved: number;
  availableQuantity: number;
}

export interface MovementContext {
  referenceType?: string;
  referenceId?: string;
  reason?: string;
  actorStaffId?: string;
}

export interface CreateReservationInput {
  variantId: string;
  quantity: number;
  referenceType: string;
  referenceId?: string;
  orderItemId?: string;
  expiresAt: Date;
}

export interface CreatedReservation {
  id: string;
  inventoryId: string;
  quantity: number;
  status: 'ACTIVE';
  expiresAt: Date;
}

export interface ExpiredReservationBatch {
  inspectedCount: number;
  expiredCount: number;
  skippedCount: number;
  failedReservationIds?: string[];
}

@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService) {}

  async listOverview(query: ListInventoryDto) {
    const {
      page,
      limit,
      search,
      status,
      fulfilmentType,
      isActive,
      stockStatus,
    } = query;
    const stockFilters: Record<
      InventoryStockStatus,
      Prisma.ProductVariantWhereInput
    > = {
      NOT_TRACKED: { product: { fulfilmentType: 'MADE_TO_ORDER' } },
      NOT_INITIALIZED: {
        product: { fulfilmentType: { not: 'MADE_TO_ORDER' } },
        inventory: null,
      },
      IN_STOCK: {
        inventory: {
          is: {
            quantityOnHand: {
              gt: this.prisma.inventory.fields.quantityReserved,
            },
          },
        },
      },
      OUT_OF_STOCK: {
        inventory: {
          is: {
            quantityOnHand: {
              equals: this.prisma.inventory.fields.quantityReserved,
            },
          },
        },
      },
    };
    const where: Prisma.ProductVariantWhereInput = {
      AND: [
        {
          product: {
            ...(status ? { status } : {}),
            ...(fulfilmentType ? { fulfilmentType } : {}),
          },
        },
        ...(isActive === undefined ? [] : [{ isActive }]),
        ...(stockStatus ? [stockFilters[stockStatus]] : []),
        ...(search
          ? [
              {
                OR: [
                  { sku: { contains: search, mode: 'insensitive' as const } },
                  {
                    product: {
                      name: { contains: search, mode: 'insensitive' as const },
                    },
                  },
                  {
                    product: {
                      slug: { contains: search, mode: 'insensitive' as const },
                    },
                  },
                ],
              },
            ]
          : []),
      ],
    };
    return this.prisma.$transaction(
      async (tx) => {
        const records = await tx.productVariant.findMany({
          where,
          select: overviewSelect,
          skip: (page - 1) * limit,
          take: limit,
          orderBy: [{ sku: 'asc' }, { id: 'asc' }],
        });
        const total = await tx.productVariant.count({ where });
        return {
          items: records.map((record) => this.toOverview(record)),
          total,
          page,
          limit,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async getOverview(variantId: string) {
    const record = await this.prisma.productVariant.findUnique({
      where: { id: variantId },
      select: overviewSelect,
    });
    if (!record) throw new NotFoundException('Variant was not found');
    return this.toOverview(record);
  }

  private toOverview(record: OverviewRecord) {
    const inventory = record.inventory
      ? this.toBalance(record.inventory)
      : null;
    const stockStatus: InventoryStockStatus =
      record.product.fulfilmentType === 'MADE_TO_ORDER'
        ? 'NOT_TRACKED'
        : !inventory
          ? 'NOT_INITIALIZED'
          : inventory.availableQuantity > 0
            ? 'IN_STOCK'
            : 'OUT_OF_STOCK';
    return {
      product: record.product,
      variant: { id: record.id, sku: record.sku, isActive: record.isActive },
      inventory,
      stockStatus,
    };
  }

  async createInventory(variantId: string): Promise<InventoryBalance> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<LockedInventoryRow[]>(Prisma.sql`
        INSERT INTO "Inventory" (
          "id", "variantId", "quantityOnHand", "quantityReserved",
          "createdAt", "updatedAt"
        ) VALUES (
          ${randomUUID()}::uuid, ${variantId}::uuid, 0, 0,
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
        RETURNING *
      `);

      return this.toBalance(rows[0]!);
    });
  }

  async adjustStock(
    variantId: string,
    input: AdjustInventoryDto,
    actorStaffId: string,
  ): Promise<InventoryBalance> {
    // Keep staff policy at this boundary; reservation/system callers retain
    // their existing stock methods and movement semantics.
    this.assertPositiveInteger(input.quantity);
    if (
      input.quantity > MAX_INVENTORY_QUANTITY ||
      !['ADD', 'DEDUCT'].includes(input.operation)
    ) {
      throw new BadRequestException('Invalid inventory adjustment');
    }
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!reason || reason.length > 1000) {
      throw new BadRequestException(
        'An adjustment reason of 1–1000 characters is required',
      );
    }
    if (!actorStaffId)
      throw new BadRequestException('An authenticated staff actor is required');
    const variant = await this.getOverview(variantId);
    if (variant.product.fulfilmentType === 'MADE_TO_ORDER') {
      throw new BadRequestException(
        'Made-to-order variants do not use inventory balances',
      );
    }
    if (input.operation === 'DEDUCT' && !variant.inventory) {
      throw new ConflictException(
        'Inventory is not initialized. Add stock first.',
      );
    }
    const context = { reason, actorStaffId };
    try {
      return input.operation === 'ADD'
        ? await this.stockIn(
            variantId,
            input.quantity,
            context,
            'ADJUSTMENT_IN',
          )
        : await this.stockOut(
            variantId,
            input.quantity,
            context,
            'ADJUSTMENT_OUT',
          );
    } catch (error: unknown) {
      // A variant may disappear/change eligibility after the initial read.
      // Only map known database races; unexpected failures must remain visible.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2010'
      ) {
        if (error.meta?.['code'] === '23503')
          throw new NotFoundException('Variant was not found');
        if (
          error.meta?.['code'] === 'P0001' &&
          String(error.meta?.['message']).includes('Made-to-order variants')
        ) {
          throw new BadRequestException(
            'Made-to-order variants do not use inventory balances',
          );
        }
      }
      throw error;
    }
  }

  async listMovements(variantId: string, query: ListInventoryMovementsDto) {
    return this.prisma.$transaction(
      async (tx) => {
        const variant = await tx.productVariant.findUnique({
          where: { id: variantId },
          select: { id: true },
        });
        if (!variant) throw new NotFoundException('Variant was not found');
        const where: Prisma.InventoryMovementWhereInput = {
          inventory: { variantId },
          ...(query.movementType ? { movementType: query.movementType } : {}),
        };
        const records = await tx.inventoryMovement.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (query.page - 1) * query.limit,
          take: query.limit,
        });
        const total = await tx.inventoryMovement.count({ where });
        return {
          items: records.map((record) => ({
            ...record,
            balanceType:
              record.movementType === 'RESERVATION' ||
              record.movementType === 'RESERVATION_RELEASE'
                ? ('RESERVED' as const)
                : ('ON_HAND' as const),
          })),
          total,
          page: query.page,
          limit: query.limit,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async getBalance(variantId: string): Promise<InventoryBalance> {
    const rows = await this.prisma.$queryRaw<LockedInventoryRow[]>(Prisma.sql`
      SELECT * FROM "Inventory" WHERE "variantId" = ${variantId}::uuid
    `);
    const inventory = rows[0];
    if (!inventory) {
      throw new NotFoundException('Inventory balance was not found');
    }

    return this.toBalance(inventory);
  }

  async stockIn(
    variantId: string,
    quantity: number,
    context: MovementContext = {},
    movementType: StockInMovement = 'STOCK_IN',
  ): Promise<InventoryBalance> {
    this.assertPositiveInteger(quantity);
    this.assertContext(context);

    return this.prisma.$transaction(async (tx) => {
      // Serialize first initialization with a concurrent fulfilment change.
      // The database eligibility trigger alone cannot see an uncommitted
      // inventory insert from another transaction.
      const products = await tx.$queryRaw<
        { fulfilmentType: string }[]
      >(Prisma.sql`
        SELECT p."fulfilmentType"
          FROM "ProductVariant" v
          JOIN "Product" p ON p."id" = v."productId"
         WHERE v."id" = ${variantId}::uuid
         FOR SHARE OF p
      `);
      if (!products[0]) throw new NotFoundException('Variant was not found');
      if (products[0].fulfilmentType === 'MADE_TO_ORDER') {
        throw new BadRequestException(
          'Made-to-order variants do not use inventory balances',
        );
      }
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "Inventory" (
          "id", "variantId", "quantityOnHand", "quantityReserved",
          "createdAt", "updatedAt"
        ) VALUES (
          ${randomUUID()}::uuid, ${variantId}::uuid, 0, 0,
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
        ON CONFLICT ("variantId") DO NOTHING
      `);

      const inventory = await this.lockInventoryByVariant(tx, variantId);
      const quantityAfter = inventory.quantityOnHand + quantity;
      if (quantityAfter > MAX_INVENTORY_QUANTITY) {
        throw new ConflictException(
          'Resulting on-hand quantity exceeds the inventory limit',
        );
      }

      await tx.$executeRaw(Prisma.sql`
        UPDATE "Inventory"
           SET "quantityOnHand" = ${quantityAfter},
               "updatedAt" = CURRENT_TIMESTAMP
         WHERE "id" = ${inventory.id}::uuid
      `);
      await this.insertMovement(tx, {
        inventoryId: inventory.id,
        movementType,
        quantity,
        quantityBefore: inventory.quantityOnHand,
        quantityAfter,
        ...context,
      });

      return this.toBalance({
        ...inventory,
        quantityOnHand: quantityAfter,
      });
    });
  }

  async stockOut(
    variantId: string,
    quantity: number,
    context: MovementContext = {},
    movementType: StockOutMovement = 'STOCK_OUT',
  ): Promise<InventoryBalance> {
    this.assertPositiveInteger(quantity);
    this.assertContext(context);

    return this.prisma.$transaction(async (tx) => {
      const inventory = await this.lockInventoryByVariant(tx, variantId);
      const available = inventory.quantityOnHand - inventory.quantityReserved;
      if (quantity > available) {
        throw new ConflictException('Insufficient available inventory');
      }

      const quantityAfter = inventory.quantityOnHand - quantity;
      await tx.$executeRaw(Prisma.sql`
        UPDATE "Inventory"
           SET "quantityOnHand" = ${quantityAfter},
               "updatedAt" = CURRENT_TIMESTAMP
         WHERE "id" = ${inventory.id}::uuid
      `);
      await this.insertMovement(tx, {
        inventoryId: inventory.id,
        movementType,
        quantity,
        quantityBefore: inventory.quantityOnHand,
        quantityAfter,
        ...context,
      });

      return this.toBalance({
        ...inventory,
        quantityOnHand: quantityAfter,
      });
    });
  }

  async reserve(input: CreateReservationInput): Promise<CreatedReservation> {
    this.validateReservationInput(input);
    return this.prisma.$transaction((tx) =>
      this.reserveInTransaction(tx, input),
    );
  }

  async reserveInTransaction(
    tx: InventoryTransaction,
    input: CreateReservationInput,
  ): Promise<CreatedReservation> {
    this.validateReservationInput(input);
    const inventory = await this.lockInventoryByVariant(tx, input.variantId);
    const available = inventory.quantityOnHand - inventory.quantityReserved;
    if (input.quantity > available) {
      throw new ConflictException('Insufficient available inventory');
    }

    const reservationId = randomUUID();
    const reservedAfter = inventory.quantityReserved + input.quantity;
    await tx.$executeRaw(Prisma.sql`
      UPDATE "Inventory"
         SET "quantityReserved" = ${reservedAfter},
             "updatedAt" = CURRENT_TIMESTAMP
       WHERE "id" = ${inventory.id}::uuid
    `);
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "InventoryReservation" (
        "id", "inventoryId", "quantity", "status", "referenceType",
        "referenceId", "expiresAt", "createdAt", "updatedAt", "releasedAt",
        "orderItemId"
      ) VALUES (
        ${reservationId}::uuid, ${inventory.id}::uuid, ${input.quantity},
        'ACTIVE', ${input.referenceType}, ${input.referenceId ?? null},
        ${input.expiresAt.toISOString()}::timestamptz,
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, NULL,
        ${input.orderItemId ?? null}::uuid
      )
    `);
    await this.insertMovement(tx, {
      inventoryId: inventory.id,
      movementType: 'RESERVATION',
      quantity: input.quantity,
      quantityBefore: inventory.quantityReserved,
      quantityAfter: reservedAfter,
      referenceType: 'INVENTORY_RESERVATION',
      referenceId: reservationId,
      reason: 'Stock reserved for checkout',
    });

    return {
      id: reservationId,
      inventoryId: inventory.id,
      quantity: input.quantity,
      status: 'ACTIVE',
      expiresAt: input.expiresAt,
    };
  }

  private validateReservationInput(input: CreateReservationInput): void {
    this.assertPositiveInteger(input.quantity);
    this.assertReferenceType(input.referenceType);
    if (input.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('Reservation expiry must be in the future');
    }
  }

  async releaseReservation(
    reservationId: string,
    status: ReleaseStatus = 'RELEASED',
  ): Promise<InventoryBalance> {
    return this.prisma.$transaction(async (tx) => {
      const reservation = await this.lockReservation(tx, reservationId);
      this.assertActiveReservation(reservation);
      if (status === 'EXPIRED' && !reservation.isExpired) {
        throw new ConflictException('Reservation has not expired');
      }

      const inventory = await this.lockInventoryById(
        tx,
        reservation.inventoryId,
      );
      const updatedInventory = await this.releaseLockedReservation(
        tx,
        reservation,
        inventory,
        status,
      );

      return this.toBalance(updatedInventory);
    });
  }

  async expireReservationBatch(
    batchSize: number,
    excludedReservationIds: readonly string[] = [],
  ): Promise<ExpiredReservationBatch> {
    this.assertPositiveInteger(batchSize);

    const attemptedReservationIds = new Set(excludedReservationIds);
    const failedReservationIds: string[] = [];
    let inspectedCount = 0;
    let expiredCount = 0;

    while (inspectedCount < batchSize) {
      let selectedReservationId: string | undefined;

      try {
        const expired = await this.prisma.$transaction(
          async (tx) => {
            const exclusions =
              attemptedReservationIds.size === 0
                ? Prisma.empty
                : Prisma.sql`AND "id" NOT IN (${Prisma.join(
                    [...attemptedReservationIds].map(
                      (reservationId) => Prisma.sql`${reservationId}::uuid`,
                    ),
                  )})`;
            const discovered = await tx.$queryRaw<LockedReservationRow[]>(
              Prisma.sql`
        SELECT *, ("expiresAt" <= CURRENT_TIMESTAMP) AS "isExpired"
          FROM "InventoryReservation"
         WHERE "status" = 'ACTIVE'
           AND "orderItemId" IS NULL
           AND "expiresAt" <= CURRENT_TIMESTAMP
           ${exclusions}
         ORDER BY "expiresAt", "id"
         LIMIT 1
         FOR UPDATE SKIP LOCKED
      `,
            );

            const reservation = discovered[0];
            if (!reservation) {
              return false;
            }

            selectedReservationId = reservation.id;
            const inventory = await this.lockInventoryById(
              tx,
              reservation.inventoryId,
            );
            await this.releaseLockedReservation(
              tx,
              reservation,
              inventory,
              'EXPIRED',
            );

            return true;
          },
          { maxWait: 5_000, timeout: 60_000 },
        );

        if (!expired) {
          break;
        }

        inspectedCount += 1;
        expiredCount += 1;
      } catch (error: unknown) {
        // Once a reservation has been selected, all subsequent work belongs to
        // that reservation's transaction. Isolate its rollback and continue
        // with unrelated rows, but do not retry it again during this batch.
        if (!selectedReservationId) {
          throw error;
        }

        inspectedCount += 1;
        failedReservationIds.push(selectedReservationId);
        attemptedReservationIds.add(selectedReservationId);
      }
    }

    const result: ExpiredReservationBatch = {
      inspectedCount,
      expiredCount,
      skippedCount: inspectedCount - expiredCount,
    };
    if (failedReservationIds.length > 0) {
      result.failedReservationIds = failedReservationIds;
    }
    return result;
  }

  async consumeReservation(
    reservationId: string,
    context: Pick<MovementContext, 'actorStaffId' | 'reason'> = {},
  ): Promise<InventoryBalance> {
    this.assertContext(context);

    return this.prisma.$transaction(async (tx) => {
      return this.consumeReservationInTransaction(tx, reservationId, context);
    });
  }

  async consumeReservationInTransaction(
    tx: InventoryTransaction,
    reservationId: string,
    context: Pick<MovementContext, 'actorStaffId' | 'reason'> = {},
  ): Promise<InventoryBalance> {
    const reservation = await this.lockReservation(tx, reservationId);
    this.assertActiveReservation(reservation);
    if (reservation.isExpired) {
      throw new ConflictException('Expired reservation cannot be consumed');
    }

    const inventory = await this.lockInventoryById(tx, reservation.inventoryId);
    const onHandAfter = inventory.quantityOnHand - reservation.quantity;
    const reservedAfter = inventory.quantityReserved - reservation.quantity;
    if (onHandAfter < 0 || reservedAfter < 0) {
      throw new ConflictException('Inventory reservation balance is invalid');
    }

    await tx.$executeRaw(Prisma.sql`
        UPDATE "Inventory"
           SET "quantityOnHand" = ${onHandAfter},
               "quantityReserved" = ${reservedAfter},
               "updatedAt" = CURRENT_TIMESTAMP
         WHERE "id" = ${inventory.id}::uuid
      `);
    await tx.$executeRaw(Prisma.sql`
        UPDATE "InventoryReservation"
           SET "status" = 'CONSUMED',
               "updatedAt" = CURRENT_TIMESTAMP
         WHERE "id" = ${reservation.id}::uuid
      `);
    await this.insertMovement(tx, {
      inventoryId: inventory.id,
      movementType: 'RESERVATION_RELEASE',
      quantity: reservation.quantity,
      quantityBefore: inventory.quantityReserved,
      quantityAfter: reservedAfter,
      referenceType: 'INVENTORY_RESERVATION',
      referenceId: reservation.id,
      reason: 'Reserved balance consumed by sale',
      actorStaffId: context.actorStaffId,
    });
    await this.insertMovement(tx, {
      inventoryId: inventory.id,
      movementType: 'SALE',
      quantity: reservation.quantity,
      quantityBefore: inventory.quantityOnHand,
      quantityAfter: onHandAfter,
      referenceType: 'INVENTORY_RESERVATION',
      referenceId: reservation.id,
      reason: context.reason ?? 'Reserved stock sold',
      actorStaffId: context.actorStaffId,
    });

    return this.toBalance({
      ...inventory,
      quantityOnHand: onHandAfter,
      quantityReserved: reservedAfter,
    });
  }

  async expireActiveOrderReservationsInTransaction(
    tx: InventoryTransaction,
    orderId: string,
  ): Promise<number> {
    const reservations = await tx.$queryRaw<LockedReservationRow[]>(Prisma.sql`
      SELECT r.*, (r."expiresAt" <= CURRENT_TIMESTAMP) AS "isExpired"
        FROM "InventoryReservation" r
        JOIN "OrderItem" oi ON oi."id" = r."orderItemId"
       WHERE oi."orderId" = ${orderId}::uuid
         AND r."status" = 'ACTIVE'
       ORDER BY r."id"
       FOR UPDATE OF r
    `);
    if (reservations.length === 0) {
      return 0;
    }

    const inventoryIds = [
      ...new Set(reservations.map((reservation) => reservation.inventoryId)),
    ].sort();
    const inventories = await tx.$queryRaw<LockedInventoryRow[]>(Prisma.sql`
      SELECT * FROM "Inventory"
       WHERE "id" IN (${Prisma.join(
         inventoryIds.map((inventoryId) => Prisma.sql`${inventoryId}::uuid`),
       )})
       ORDER BY "id"
       FOR UPDATE
    `);
    const inventoryById = new Map(
      inventories.map((inventory) => [inventory.id, inventory]),
    );

    for (const reservation of reservations) {
      const inventory = inventoryById.get(reservation.inventoryId);
      if (!inventory) {
        throw new NotFoundException('Inventory balance was not found');
      }
      const updated = await this.releaseLockedReservation(
        tx,
        reservation,
        inventory,
        'EXPIRED',
      );
      inventoryById.set(updated.id, updated);
    }
    return reservations.length;
  }

  private async lockInventoryByVariant(
    tx: InventoryTransaction,
    variantId: string,
  ): Promise<LockedInventoryRow> {
    const rows = await tx.$queryRaw<LockedInventoryRow[]>(Prisma.sql`
      SELECT * FROM "Inventory"
       WHERE "variantId" = ${variantId}::uuid
       FOR UPDATE
    `);
    const inventory = rows[0];
    if (!inventory) {
      throw new NotFoundException('Inventory balance was not found');
    }
    return inventory;
  }

  private async lockInventoryById(
    tx: InventoryTransaction,
    inventoryId: string,
  ): Promise<LockedInventoryRow> {
    const rows = await tx.$queryRaw<LockedInventoryRow[]>(Prisma.sql`
      SELECT * FROM "Inventory"
       WHERE "id" = ${inventoryId}::uuid
       FOR UPDATE
    `);
    const inventory = rows[0];
    if (!inventory) {
      throw new NotFoundException('Inventory balance was not found');
    }
    return inventory;
  }

  private async lockReservation(
    tx: InventoryTransaction,
    reservationId: string,
  ): Promise<LockedReservationRow> {
    const rows = await tx.$queryRaw<LockedReservationRow[]>(Prisma.sql`
      SELECT *, ("expiresAt" <= CURRENT_TIMESTAMP) AS "isExpired"
        FROM "InventoryReservation"
       WHERE "id" = ${reservationId}::uuid
       FOR UPDATE
    `);
    const reservation = rows[0];
    if (!reservation) {
      throw new NotFoundException('Inventory reservation was not found');
    }
    return reservation;
  }

  private async insertMovement(
    tx: InventoryTransaction,
    movement: MovementContext & {
      inventoryId: string;
      movementType:
        | StockInMovement
        | StockOutMovement
        | 'RESERVATION'
        | 'RESERVATION_RELEASE';
      quantity: number;
      quantityBefore: number;
      quantityAfter: number;
    },
  ): Promise<void> {
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "InventoryMovement" (
        "id", "inventoryId", "movementType", "quantity", "quantityBefore",
        "quantityAfter", "referenceType", "referenceId", "reason",
        "actorStaffId", "createdAt"
      ) VALUES (
        ${randomUUID()}::uuid,
        ${movement.inventoryId}::uuid,
        CAST(${movement.movementType} AS "InventoryMovementType"),
        ${movement.quantity},
        ${movement.quantityBefore},
        ${movement.quantityAfter},
        ${movement.referenceType ?? null},
        ${movement.referenceId ?? null},
        ${movement.reason ?? null},
        ${movement.actorStaffId ?? null}::uuid,
        CURRENT_TIMESTAMP
      )
    `);
  }

  private async releaseLockedReservation(
    tx: InventoryTransaction,
    reservation: LockedReservationRow,
    inventory: LockedInventoryRow,
    status: ReleaseStatus,
  ): Promise<LockedInventoryRow> {
    const reservedAfter = inventory.quantityReserved - reservation.quantity;
    if (reservedAfter < 0) {
      throw new ConflictException('Inventory reservation balance is invalid');
    }

    await tx.$executeRaw(Prisma.sql`
      UPDATE "Inventory"
         SET "quantityReserved" = ${reservedAfter},
             "updatedAt" = CURRENT_TIMESTAMP
       WHERE "id" = ${inventory.id}::uuid
    `);
    const updatedReservations = await tx.$executeRaw(Prisma.sql`
      UPDATE "InventoryReservation"
         SET "status" = CAST(${status} AS "InventoryReservationStatus"),
             "releasedAt" = CURRENT_TIMESTAMP,
             "updatedAt" = CURRENT_TIMESTAMP
       WHERE "id" = ${reservation.id}::uuid
         AND "status" = 'ACTIVE'
         AND (
           CAST(${status} AS "InventoryReservationStatus") <> 'EXPIRED'
           OR "expiresAt" <= CURRENT_TIMESTAMP
         )
    `);
    if (updatedReservations !== 1) {
      throw new ConflictException('Inventory reservation is already terminal');
    }

    await this.insertMovement(tx, {
      inventoryId: inventory.id,
      movementType: 'RESERVATION_RELEASE',
      quantity: reservation.quantity,
      quantityBefore: inventory.quantityReserved,
      quantityAfter: reservedAfter,
      referenceType: 'INVENTORY_RESERVATION',
      referenceId: reservation.id,
      reason:
        status === 'EXPIRED'
          ? 'Expired checkout reservation released'
          : 'Checkout reservation released',
    });

    return {
      ...inventory,
      quantityReserved: reservedAfter,
    };
  }

  private assertPositiveInteger(quantity: number): void {
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      throw new BadRequestException(
        'Inventory quantity must be a positive integer',
      );
    }
  }

  private assertContext(context: MovementContext): void {
    if (context.referenceType !== undefined) {
      this.assertReferenceType(context.referenceType);
    }
    if (
      context.referenceId !== undefined &&
      context.referenceType === undefined
    ) {
      throw new BadRequestException(
        'A reference type is required when a reference identifier is supplied',
      );
    }
  }

  private assertReferenceType(referenceType: string): void {
    if (!referenceType.trim() || referenceType !== referenceType.trim()) {
      throw new BadRequestException(
        'Reference type must be a non-empty trimmed value',
      );
    }
  }

  private assertActiveReservation(reservation: LockedReservationRow): void {
    if (reservation.status !== 'ACTIVE') {
      throw new ConflictException('Inventory reservation is already terminal');
    }
  }

  private toBalance(inventory: LockedInventoryRow): InventoryBalance {
    return {
      id: inventory.id,
      variantId: inventory.variantId,
      quantityOnHand: inventory.quantityOnHand,
      quantityReserved: inventory.quantityReserved,
      availableQuantity: inventory.quantityOnHand - inventory.quantityReserved,
    };
  }
}
