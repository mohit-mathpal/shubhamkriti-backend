import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { CartTokenService } from '../cart/cart-token.service.js';
import type { OrderConfirmationResponse } from '../checkout/checkout.service.js';
import type { ListOrdersDto } from './orders.dto.js';
import type {
  AdminOrderDetailResponse,
  CustomerOrderDetailResponse,
  AdminOrderItemResponse,
  OrderListItemResponse,
  OrderPageResponse,
  OrderReservationSummaryResponse,
} from './orders.response.js';
import { ImageStorage } from '../catalogue/image-storage.service.js';
import { CloudinaryImageStorage } from '../catalogue/cloudinary-image-storage.service.js';
import { publicMedia } from '../catalogue/public-media.js';

type Tx = Prisma.TransactionClient;
type Header = Omit<OrderConfirmationResponse, 'items'> & { internalId: string };
type SummaryItem = {
  fulfilmentType: string;
  reservation: { status: string } | null;
};
type ListRow = Omit<OrderListItemResponse, 'reservationSummary'> & {
  internalId: string;
};

// Explicit projections keep secrets out of both staff and guest responses.
const orderColumns = Prisma.sql`
  o."publicId"::text AS "orderId", o."status" AS "orderStatus",
  o."paymentStatus", o."fulfilmentMethod", o."currencyCode" AS "currency",
  o."total"::text AS "total",
  to_char(o."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
  to_char(o."expiresAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "expiresAt",
  to_char(o."reservationExpiresAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "reservationExpiresAt"
`;

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: CartTokenService,
    @Optional() private readonly images?: ImageStorage,
    @Optional() private readonly cloud?: CloudinaryImageStorage,
  ) {}

  async list(query: ListOrdersDto): Promise<OrderPageResponse> {
    if (
      [query.createdFrom, query.createdTo].some(
        (value) => value !== undefined && !Number.isFinite(Date.parse(value)),
      )
    ) {
      throw new BadRequestException('Creation dates must be valid timestamps');
    }
    if (
      query.createdFrom &&
      query.createdTo &&
      new Date(query.createdFrom) >= new Date(query.createdTo)
    ) {
      throw new BadRequestException('createdFrom must be before createdTo');
    }
    const predicates = [Prisma.sql`TRUE`];
    if (query.orderStatus)
      predicates.push(
        Prisma.sql`o."status" = ${query.orderStatus}::"OrderStatus"`,
      );
    if (query.orderId)
      predicates.push(Prisma.sql`o."publicId" = ${query.orderId}::uuid`);
    if (query.createdFrom)
      predicates.push(
        Prisma.sql`o."createdAt" >= ${query.createdFrom}::timestamptz`,
      );
    if (query.createdTo)
      predicates.push(
        Prisma.sql`o."createdAt" < ${query.createdTo}::timestamptz`,
      );
    const where = Prisma.join(predicates, ' AND ');
    return this.read(async (tx) => {
      const counts = await tx.$queryRaw<Array<{ total: number }>>(
        Prisma.sql`SELECT count(*)::int AS "total" FROM "Order" o WHERE ${where}`,
      );
      const rows = await tx.$queryRaw<ListRow[]>(Prisma.sql`
        SELECT o."id"::text AS "internalId", ${orderColumns}, o."recipientName"
        FROM "Order" o WHERE ${where}
        ORDER BY o."createdAt" DESC, o."id" DESC
        LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}
      `);
      const lines = rows.length
        ? await tx.orderItem.findMany({
            where: { orderId: { in: rows.map((row) => row.internalId) } },
            select: {
              orderId: true,
              fulfilmentType: true,
              reservation: { select: { status: true } },
            },
          })
        : [];
      const byOrder = new Map<string, SummaryItem[]>();
      for (const line of lines) {
        const group = byOrder.get(line.orderId) ?? [];
        group.push(line);
        byOrder.set(line.orderId, group);
      }
      return {
        items: rows.map(({ internalId, ...row }) => ({
          ...row,
          reservationSummary: this.summary(byOrder.get(internalId) ?? []),
        })),
        total: counts[0]!.total,
        page: query.page,
        limit: query.limit,
      };
    });
  }

  detail(orderId: string): Promise<AdminOrderDetailResponse> {
    return this.read(async (tx) => {
      const header = await this.header(tx, orderId);
      const items = await this.items(tx, header.internalId);
      const { internalId: _internalId, ...order } = header;
      return { ...order, items, reservationSummary: this.summary(items) };
    });
  }

  async receipt(
    orderId: string,
    guestToken: string | undefined,
  ): Promise<OrderConfirmationResponse> {
    const tokenHash = guestToken ? this.tokens.hash(guestToken) : null;
    if (!isUUID(orderId) || !tokenHash) throw this.notFound();
    const order = await this.read(async (tx) => {
      const header = await this.header(tx, orderId, tokenHash);
      const items = await this.items(tx, header.internalId);
      const { internalId: _internalId, ...order } = header;
      return {
        ...order,
        items: items.map(({ reservation: _reservation, ...item }) => item),
      };
    });
    return this.withProductImages(order);
  }

  async customerDetail(
    orderId: string,
    customerId: string,
  ): Promise<CustomerOrderDetailResponse> {
    const order = await this.read(async (tx) => {
      const header = await this.header(tx, orderId, undefined, customerId);
      const items = await this.items(tx, header.internalId);
      const { internalId: _id, ...order } = header;
      return {
        ...order,
        items: items.map(({ reservation: _reservation, ...item }) => item),
      };
    });
    const withImages = await this.withProductImages(order);
    return {
      ...withImages,
      items: withImages.items.map((item) => ({
        ...item,
        imageUrl: item.imageUrl ?? null,
      })),
    };
  }

  // The caller supplies an already-authorized order. Media is optional and is
  // resolved after the order transaction commits.
  async withProductImages(
    order: OrderConfirmationResponse,
  ): Promise<OrderConfirmationResponse> {
    const media = new Map<string, string>();
    try {
      const sources = await this.prisma.orderItem.findMany({
        where: {
          order: { publicId: order.orderId },
          product: { status: 'ACTIVE' },
        },
        select: {
          sku: true,
          product: {
            select: {
              id: true,
              media: {
                orderBy: [{ isPrimary: 'desc' }, { displayOrder: 'asc' }],
              },
            },
          },
        },
      });
      await Promise.allSettled(
        sources.map(async ({ sku, product }) => {
          if (!product) return;
          const [image] = await publicMedia(
            product.media,
            product.id,
            this.images,
            this.cloud,
          );
          if (image) media.set(sku, image.mediaUrl);
        }),
      );
    } catch {
      // A media lookup failure must not prevent customers from seeing their order.
    }
    return {
      ...order,
      items: order.items.map((item) => {
        const imageUrl = media.get(item.sku);
        return imageUrl ? { ...item, imageUrl } : item;
      }),
    };
  }

  async claim(
    orderId: string,
    customerId: string,
    guestToken: string | undefined,
  ): Promise<CustomerOrderDetailResponse> {
    const hash = guestToken ? this.tokens.hash(guestToken) : null;
    if (!hash || !isUUID(orderId)) throw this.notFound();
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{ id: string; customerId: string | null }>
      >(Prisma.sql`
        SELECT o."id", o."customerId" FROM "Order" o JOIN "Cart" c ON c."id" = o."cartId"
        WHERE o."publicId" = ${orderId}::uuid AND c."customerId" IS NULL AND c."guestTokenHash" = ${hash}
        AND o."customerId" IS NULL FOR UPDATE OF o
      `);
      const order = rows[0];
      if (!order) throw this.notFound();
      const claim = await tx.guestOrderClaim.findUnique({
        where: { orderId: order.id },
      });
      if (claim) {
        if (claim.customerId !== customerId) throw this.notFound();
        return;
      }
      await tx.guestOrderClaim.create({
        data: { orderId: order.id, customerId },
      });
      await tx.authAuditEvent.create({
        data: {
          eventType: 'GUEST_ORDER_CLAIMED',
          targetType: 'ORDER',
          targetId: orderId,
          actorSubjectType: 'CUSTOMER',
          actorCustomerAccountId: (
            await tx.customerAccount.findUniqueOrThrow({
              where: { customerId },
              select: { id: true },
            })
          ).id,
        },
      });
    });
    return this.customerDetail(orderId, customerId);
  }

  private async header(
    tx: Tx,
    orderId: string,
    tokenHash?: Uint8Array,
    customerId?: string,
  ): Promise<Header> {
    const ownership = tokenHash
      ? Prisma.sql`
      AND EXISTS (SELECT 1 FROM "Cart" c WHERE c."id" = o."cartId"
        AND c."customerId" IS NULL AND c."guestTokenHash" = ${tokenHash})
    `
      : customerId
        ? Prisma.sql`AND (o."customerId" = ${customerId}::uuid OR EXISTS (
          SELECT 1 FROM "GuestOrderClaim" gc WHERE gc."orderId" = o."id" AND gc."customerId" = ${customerId}::uuid))`
        : Prisma.empty;
    const rows = await tx.$queryRaw<Header[]>(Prisma.sql`
      SELECT o."id"::text AS "internalId", ${orderColumns}, o."subtotal"::text AS "subtotal",
        jsonb_build_object('recipientName', o."recipientName", 'email', o."email", 'phone', o."phone") AS "contact",
        CASE WHEN o."fulfilmentMethod" = 'HOME_DELIVERY' THEN jsonb_build_object(
          'addressLine1', o."addressLine1", 'addressLine2', o."addressLine2", 'landmark', o."landmark",
          'locality', o."locality", 'city', o."city", 'district', o."district", 'state', o."state",
          'postalCode', o."postalCode", 'countryCode', o."countryCode") ELSE NULL END AS "deliveryAddress"
      FROM "Order" o WHERE o."publicId" = ${orderId}::uuid ${ownership}
    `);
    if (!rows[0]) throw this.notFound();
    return rows[0];
  }

  private items(tx: Tx, orderId: string): Promise<AdminOrderItemResponse[]> {
    return tx.$queryRaw<AdminOrderItemResponse[]>(Prisma.sql`
      SELECT oi."productName", oi."sku", oi."variantDisplay" AS "variant", oi."metalCategory",
        oi."netMetalWeight"::text AS "netMetalWeight", oi."weightUnit", oi."fulfilmentType",
        oi."quantity", oi."unitPrice"::text AS "unitPrice", oi."lineTotal"::text AS "lineTotal",
        CASE WHEN r."id" IS NULL THEN NULL ELSE jsonb_build_object(
          'status', r."status", 'quantity', r."quantity",
          'expiresAt', to_char(r."expiresAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'releasedAt', to_char(r."releasedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END AS "reservation"
      FROM "OrderItem" oi LEFT JOIN "InventoryReservation" r ON r."orderItemId" = oi."id"
      WHERE oi."orderId" = ${orderId}::uuid ORDER BY oi."id" ASC
    `);
  }

  private summary(items: SummaryItem[]): OrderReservationSummaryResponse {
    const result: OrderReservationSummaryResponse = {
      status: 'NOT_REQUIRED',
      trackedItemCount: 0,
      activeCount: 0,
      releasedCount: 0,
      consumedCount: 0,
      expiredCount: 0,
      missingCount: 0,
    };
    const states = new Set<OrderReservationSummaryResponse['status']>();
    for (const item of items) {
      if (item.fulfilmentType !== 'MADE_TO_ORDER') result.trackedItemCount++;
      if (!item.reservation) {
        if (item.fulfilmentType !== 'MADE_TO_ORDER') {
          result.missingCount++;
          states.add('MISSING');
        }
        continue;
      }
      switch (item.reservation.status) {
        case 'ACTIVE':
          result.activeCount++;
          states.add('ACTIVE');
          break;
        case 'RELEASED':
          result.releasedCount++;
          states.add('RELEASED');
          break;
        case 'CONSUMED':
          result.consumedCount++;
          states.add('CONSUMED');
          break;
        case 'EXPIRED':
          result.expiredCount++;
          states.add('EXPIRED');
          break;
      }
    }
    result.status =
      states.size > 1
        ? 'MIXED'
        : (states.values().next().value ?? 'NOT_REQUIRED');
    return result;
  }

  private read<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        return work(tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private notFound(): NotFoundException {
    return new NotFoundException('Order was not found');
  }
}
