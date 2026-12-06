import { publicMedia } from '../catalogue/public-media.js';
import { ImageStorage } from '../catalogue/image-storage.service.js';
import { CloudinaryImageStorage } from '../catalogue/cloudinary-image-storage.service.js';
import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { EnvironmentVariables } from '../../config/environment.validation.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { MetalCategory } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { PricingService } from '../pricing/pricing.service.js';
import { publicPrice, type PublicPrice } from '../pricing/public-price.js';
import { CartTokenService } from './cart-token.service.js';
import { cartError } from './cart.errors.js';

type CartTransaction = Prisma.TransactionClient;

export interface CartIdentityRow {
  id: string;
  publicId: string;
  customerId: string | null;
  expiresAt: Date;
  status: 'ACTIVE' | 'CHECKED_OUT';
}

interface EligibleVariant {
  id: string;
  fulfilmentType: 'READY_TO_SHIP' | 'MADE_TO_ORDER' | 'BOTH';
  availableQuantity: number | null;
}

export type CartItemStatus =
  'AVAILABLE' | 'INSUFFICIENT_STOCK' | 'UNAVAILABLE' | 'INSPECTION_REQUIRED';

export interface CartItemResponse {
  itemId: string;
  variantId: string;
  product: {
    name: string;
    slug: string;
    metalCategory: MetalCategory;
    primaryImage: { url: string; altText: string } | null;
  } | null;
  variant: {
    sku: string;
    options: Array<{ name: string; value: string }>;
  } | null;
  fulfilmentType: 'READY_TO_SHIP' | 'MADE_TO_ORDER' | 'BOTH' | null;
  quantity: number;
  pricing: PublicPrice;
  lineTotal: string | null;
  availability: {
    status: CartItemStatus;
    stockCheckApplied: boolean;
    availableQuantity: number | null;
  };
}

export interface CartResponse {
  cartId: string;
  expiresAt: string;
  currency: 'INR';
  items: CartItemResponse[];
  maxItemQuantity: number;
  subtotal: string | null;
  pricingComplete: boolean;
  validForCheckoutHandoff: boolean;
}

export interface CreatedGuestCart {
  guestToken: string;
  cart: CartResponse;
}

@Injectable()
export class CartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingService,
    private readonly tokens: CartTokenService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    @Optional() private readonly storage?: ImageStorage,
    @Optional() private readonly cloud?: CloudinaryImageStorage,
  ) {}

  async createGuestCart(): Promise<CreatedGuestCart> {
    const guestToken = this.tokens.generate();
    const tokenHash = this.tokens.hash(guestToken)!;
    const cartId = randomUUID();
    const publicId = randomUUID();
    const rows = await this.prisma.$queryRaw<CartIdentityRow[]>(Prisma.sql`
      INSERT INTO "Cart" (
        "id", "publicId", "guestTokenHash", "customerId", "expiresAt",
        "createdAt", "updatedAt"
      ) VALUES (
        ${cartId}::uuid, ${publicId}::uuid, ${tokenHash}, NULL,
        CURRENT_TIMESTAMP + make_interval(days => ${this.ttlDays()}),
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      )
      RETURNING "id", "publicId", "customerId", "expiresAt", "status"
    `);

    return {
      guestToken,
      cart: this.emptyCartResponse(rows[0]!),
    };
  }

  async createCustomerCart(customerId: string): Promise<CartResponse> {
    const existing = await this.prisma.cart.findFirst({
      where: { customerId, status: 'ACTIVE' },
      select: {
        id: true,
        publicId: true,
        customerId: true,
        expiresAt: true,
        status: true,
      },
    });
    if (existing) {
      if (existing.expiresAt <= new Date()) {
        await this.prisma.$executeRaw(Prisma.sql`
          UPDATE "Cart"
             SET "expiresAt" = CURRENT_TIMESTAMP + make_interval(days => ${this.ttlDays()}),
                 "updatedAt" = CURRENT_TIMESTAMP
           WHERE "id" = ${existing.id}::uuid AND "status" = 'ACTIVE'
        `);
        return this.getCustomerCart(customerId);
      }
      return this.buildCartResponse(existing);
    }
    try {
      const rows = await this.prisma.$queryRaw<CartIdentityRow[]>(Prisma.sql`
        INSERT INTO "Cart" (
          "id", "publicId", "guestTokenHash", "customerId", "expiresAt",
          "createdAt", "updatedAt"
        ) VALUES (
          ${randomUUID()}::uuid, ${randomUUID()}::uuid, NULL, ${customerId}::uuid,
          CURRENT_TIMESTAMP + make_interval(days => ${this.ttlDays()}),
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
        RETURNING "id", "publicId", "customerId", "expiresAt", "status"
      `);
      return this.emptyCartResponse(rows[0]!);
    } catch (error: unknown) {
      if (!this.isUniqueConstraintViolation(error)) throw error;
      const winner = await this.prisma.cart.findFirst({
        where: { customerId, status: 'ACTIVE' },
        select: {
          id: true,
          publicId: true,
          customerId: true,
          expiresAt: true,
          status: true,
        },
      });
      if (!winner) throw error;
      return this.buildCartResponse(winner);
    }
  }

  async getCustomerCart(customerId: string): Promise<CartResponse> {
    return this.buildCartResponse(
      await this.findActiveCustomerCart(customerId),
    );
  }

  async addCustomerItem(
    customerId: string,
    variantId: string,
    quantity: number,
  ): Promise<CartResponse> {
    this.assertQuantity(quantity);
    return this.mutateCart(async (tx) => {
      const cart = await this.lockActiveCustomerCart(tx, customerId);
      const existing = await tx.cartItem.findUnique({
        where: { cartId_variantId: { cartId: cart.id, variantId } },
      });
      const nextQuantity = (existing?.quantity ?? 0) + quantity;
      this.assertQuantity(nextQuantity);
      await this.assertVariantCanBeMutated(tx, variantId, nextQuantity);
      if (existing) {
        await tx.cartItem.update({
          where: { id: existing.id },
          data: { quantity: nextQuantity },
        });
      } else {
        await tx.cartItem.create({
          data: {
            id: randomUUID(),
            publicId: randomUUID(),
            cartId: cart.id,
            variantId,
            quantity,
          },
        });
      }
      await this.touchCart(tx, cart.id);
      return this.buildCartResponseInTransaction(tx, cart);
    });
  }

  async updateCustomerItem(
    customerId: string,
    itemPublicId: string,
    quantity: number,
  ): Promise<CartResponse> {
    this.assertQuantity(quantity);
    return this.mutateCart(async (tx) => {
      const cart = await this.lockActiveCustomerCart(tx, customerId);
      const item = await tx.cartItem.findFirst({
        where: { publicId: itemPublicId, cartId: cart.id },
      });
      if (!item)
        throw cartError('CART_ITEM_NOT_FOUND', 'Cart item was not found');
      await this.assertVariantCanBeMutated(tx, item.variantId, quantity);
      await tx.cartItem.update({ where: { id: item.id }, data: { quantity } });
      await this.touchCart(tx, cart.id);
      return this.buildCartResponseInTransaction(tx, cart);
    });
  }

  async removeCustomerItem(
    customerId: string,
    itemPublicId: string,
  ): Promise<CartResponse> {
    return this.mutateCart(async (tx) => {
      const cart = await this.lockActiveCustomerCart(tx, customerId);
      const removed = await tx.cartItem.deleteMany({
        where: { publicId: itemPublicId, cartId: cart.id },
      });
      if (removed.count !== 1) {
        throw cartError('CART_ITEM_NOT_FOUND', 'Cart item was not found');
      }
      await this.touchCart(tx, cart.id);
      return this.buildCartResponseInTransaction(tx, cart);
    });
  }

  async clearCustomerCart(customerId: string): Promise<CartResponse> {
    return this.mutateCart(async (tx) => {
      const cart = await this.lockActiveCustomerCart(tx, customerId);
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await this.touchCart(tx, cart.id);
      return this.buildCartResponseInTransaction(tx, cart);
    });
  }

  async getGuestCart(guestToken: string | undefined): Promise<CartResponse> {
    const cart = await this.findActiveGuestCart(guestToken);
    return this.buildCartResponse(cart);
  }

  async addItem(
    guestToken: string | undefined,
    variantId: string,
    quantity: number,
  ): Promise<CartResponse> {
    this.assertQuantity(quantity);
    return this.mutateCart(async (tx) => {
      const cart = await this.lockActiveGuestCart(tx, guestToken);
      const existing = await tx.cartItem.findUnique({
        where: { cartId_variantId: { cartId: cart.id, variantId } },
      });
      const nextQuantity = (existing?.quantity ?? 0) + quantity;
      this.assertQuantity(nextQuantity);
      await this.assertVariantCanBeMutated(tx, variantId, nextQuantity);

      if (existing) {
        await tx.cartItem.update({
          where: { id: existing.id },
          data: { quantity: nextQuantity },
        });
      } else {
        await tx.cartItem.create({
          data: {
            id: randomUUID(),
            publicId: randomUUID(),
            cartId: cart.id,
            variantId,
            quantity,
          },
        });
      }
      await this.touchCart(tx, cart.id);
      return this.buildCartResponseInTransaction(tx, cart);
    });
  }

  async updateItem(
    guestToken: string | undefined,
    itemPublicId: string,
    quantity: number,
  ): Promise<CartResponse> {
    this.assertQuantity(quantity);
    return this.mutateCart(async (tx) => {
      const cart = await this.lockActiveGuestCart(tx, guestToken);
      const item = await tx.cartItem.findFirst({
        where: { publicId: itemPublicId, cartId: cart.id },
      });
      if (!item) {
        throw cartError('CART_ITEM_NOT_FOUND', 'Cart item was not found');
      }
      await this.assertVariantCanBeMutated(tx, item.variantId, quantity);
      if (item.quantity !== quantity) {
        await tx.cartItem.update({
          where: { id: item.id },
          data: { quantity },
        });
        await this.touchCart(tx, cart.id);
      }
      return this.buildCartResponseInTransaction(tx, cart);
    });
  }

  async removeItem(
    guestToken: string | undefined,
    itemPublicId: string,
  ): Promise<CartResponse> {
    return this.mutateCart(async (tx) => {
      const cart = await this.lockActiveGuestCart(tx, guestToken);
      const removed = await tx.cartItem.deleteMany({
        where: { publicId: itemPublicId, cartId: cart.id },
      });
      if (removed.count !== 1) {
        throw cartError('CART_ITEM_NOT_FOUND', 'Cart item was not found');
      }
      await this.touchCart(tx, cart.id);
      return this.buildCartResponseInTransaction(tx, cart);
    });
  }

  async clearCart(guestToken: string | undefined): Promise<CartResponse> {
    return this.mutateCart(async (tx) => {
      const cart = await this.lockActiveGuestCart(tx, guestToken);
      const removed = await tx.cartItem.deleteMany({
        where: { cartId: cart.id },
      });
      if (removed.count > 0) {
        await this.touchCart(tx, cart.id);
      }
      return this.buildCartResponseInTransaction(tx, cart);
    });
  }

  async lockGuestCartForCheckout(
    tx: CartTransaction,
    guestToken: string | undefined,
  ): Promise<CartIdentityRow> {
    const tokenHash = this.tokenHashOrNotFound(guestToken);
    const rows = await tx.$queryRaw<CartIdentityRow[]>(Prisma.sql`
      SELECT "id", "publicId", "customerId", "expiresAt", "status"
        FROM "Cart"
       WHERE "guestTokenHash" = ${tokenHash}
         AND "customerId" IS NULL
         AND ("status" = 'CHECKED_OUT' OR "expiresAt" > CURRENT_TIMESTAMP)
       LIMIT 1
       FOR UPDATE
    `);
    return rows[0] ?? this.cartNotFound();
  }

  async getGuestCartForCheckout(
    tx: CartTransaction,
    guestToken: string | undefined,
  ): Promise<CartIdentityRow> {
    const tokenHash = this.tokenHashOrNotFound(guestToken);
    const rows = await tx.$queryRaw<CartIdentityRow[]>(Prisma.sql`
      SELECT "id", "publicId", "customerId", "expiresAt", "status"
        FROM "Cart"
       WHERE "guestTokenHash" = ${tokenHash}
         AND "customerId" IS NULL
         AND "status" = 'ACTIVE'
         AND "expiresAt" > CURRENT_TIMESTAMP
       LIMIT 1
    `);
    return rows[0] ?? this.cartNotFound();
  }

  async lockCustomerCartForCheckout(
    tx: CartTransaction,
    customerId: string,
  ): Promise<CartIdentityRow> {
    const rows = await tx.$queryRaw<CartIdentityRow[]>(Prisma.sql`
      SELECT "id", "publicId", "customerId", "expiresAt", "status"
        FROM "Cart"
       WHERE "customerId" = ${customerId}::uuid
         AND "guestTokenHash" IS NULL
         AND ("status" = 'CHECKED_OUT' OR "expiresAt" > CURRENT_TIMESTAMP)
       ORDER BY CASE WHEN "status" = 'ACTIVE' THEN 0 ELSE 1 END,
                "createdAt" DESC
       LIMIT 1
       FOR UPDATE
    `);
    return rows[0] ?? this.cartNotFound();
  }

  async getCustomerCartForCheckout(
    tx: CartTransaction,
    customerId: string,
  ): Promise<CartIdentityRow> {
    const rows = await tx.$queryRaw<CartIdentityRow[]>(Prisma.sql`
      SELECT "id", "publicId", "customerId", "expiresAt", "status"
        FROM "Cart"
       WHERE "customerId" = ${customerId}::uuid
         AND "guestTokenHash" IS NULL
         AND "status" = 'ACTIVE'
         AND "expiresAt" > CURRENT_TIMESTAMP
       LIMIT 1
    `);
    return rows[0] ?? this.cartNotFound();
  }

  async markCheckedOut(tx: CartTransaction, cartId: string): Promise<void> {
    const updated = await tx.$executeRaw(Prisma.sql`
      UPDATE "Cart"
         SET "status" = 'CHECKED_OUT',
             "checkedOutAt" = CURRENT_TIMESTAMP,
             "updatedAt" = CURRENT_TIMESTAMP
       WHERE "id" = ${cartId}::uuid
         AND "status" = 'ACTIVE'
    `);
    if (updated !== 1) {
      throw cartError(
        'CART_ALREADY_CHECKED_OUT',
        'Cart is already checked out',
      );
    }
  }

  private async findActiveGuestCart(
    guestToken: string | undefined,
  ): Promise<CartIdentityRow> {
    const tokenHash = this.tokenHashOrNotFound(guestToken);
    const rows = await this.prisma.$queryRaw<CartIdentityRow[]>(Prisma.sql`
      SELECT "id", "publicId", "customerId", "expiresAt", "status"
        FROM "Cart"
       WHERE "guestTokenHash" = ${tokenHash}
         AND "customerId" IS NULL
         AND "status" = 'ACTIVE'
         AND "expiresAt" > CURRENT_TIMESTAMP
       LIMIT 1
    `);
    return rows[0] ?? this.cartNotFound();
  }

  private async lockActiveGuestCart(
    tx: CartTransaction,
    guestToken: string | undefined,
  ): Promise<CartIdentityRow> {
    const tokenHash = this.tokenHashOrNotFound(guestToken);
    const rows = await tx.$queryRaw<CartIdentityRow[]>(Prisma.sql`
      SELECT "id", "publicId", "customerId", "expiresAt", "status"
        FROM "Cart"
       WHERE "guestTokenHash" = ${tokenHash}
         AND "customerId" IS NULL
         AND "status" = 'ACTIVE'
         AND "expiresAt" > CURRENT_TIMESTAMP
       LIMIT 1
       FOR UPDATE
    `);
    return rows[0] ?? this.cartNotFound();
  }

  private async findActiveCustomerCart(
    customerId: string,
  ): Promise<CartIdentityRow> {
    const rows = await this.prisma.$queryRaw<CartIdentityRow[]>(Prisma.sql`
      SELECT "id", "publicId", "customerId", "expiresAt", "status"
        FROM "Cart"
       WHERE "customerId" = ${customerId}::uuid
         AND "guestTokenHash" IS NULL
         AND "status" = 'ACTIVE'
         AND "expiresAt" > CURRENT_TIMESTAMP
       LIMIT 1
    `);
    return rows[0] ?? this.cartNotFound();
  }

  private async lockActiveCustomerCart(
    tx: CartTransaction,
    customerId: string,
  ): Promise<CartIdentityRow> {
    const rows = await tx.$queryRaw<CartIdentityRow[]>(Prisma.sql`
      SELECT "id", "publicId", "customerId", "expiresAt", "status"
        FROM "Cart"
       WHERE "customerId" = ${customerId}::uuid
         AND "guestTokenHash" IS NULL
         AND "status" = 'ACTIVE'
         AND "expiresAt" > CURRENT_TIMESTAMP
       LIMIT 1
       FOR UPDATE
    `);
    return rows[0] ?? this.cartNotFound();
  }

  private async assertVariantCanBeMutated(
    tx: CartTransaction,
    variantId: string,
    requestedQuantity: number,
  ): Promise<EligibleVariant> {
    const variant = await tx.productVariant.findFirst({
      where: {
        id: variantId,
        isActive: true,
        product: { status: 'ACTIVE', category: { status: 'ACTIVE' } },
      },
      include: { product: true, inventory: true },
    });
    if (!variant) {
      throw cartError(
        'VARIANT_UNAVAILABLE',
        'Sellable product variant was not found',
      );
    }

    if (variant.product.fulfilmentType === 'MADE_TO_ORDER') {
      return {
        id: variant.id,
        fulfilmentType: variant.product.fulfilmentType,
        availableQuantity: null,
      };
    }

    const availableQuantity = variant.inventory
      ? variant.inventory.quantityOnHand - variant.inventory.quantityReserved
      : 0;
    if (requestedQuantity > availableQuantity) {
      throw cartError(
        'INSUFFICIENT_STOCK',
        'Requested quantity exceeds currently available stock; cart checks do not reserve inventory',
      );
    }
    return {
      id: variant.id,
      fulfilmentType: variant.product.fulfilmentType,
      availableQuantity,
    };
  }

  private async buildCartResponse(
    identity: CartIdentityRow,
  ): Promise<CartResponse> {
    return this.prisma.$transaction(
      (tx) => this.buildCartResponseInTransaction(tx, identity),
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: 5_000,
        timeout: 30_000,
      },
    );
  }

  private async mutateCart(
    work: (tx: CartTransaction) => Promise<CartResponse>,
  ): Promise<CartResponse> {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await this.prisma.$transaction(work, {
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
          maxWait: 5_000,
          timeout: 30_000,
        });
      } catch (error: unknown) {
        // Retry only serialization/deadlock failures known to have aborted the
        // transaction. Never replay a request after an uncertain commit/network error.
        if (!(error instanceof Prisma.PrismaClientKnownRequestError))
          throw error;
        const meta = error.meta as
          | {
              driverAdapterError?: { cause?: { originalCode?: string } };
            }
          | undefined;
        const databaseCode = meta?.driverAdapterError?.cause?.originalCode;
        const aborted =
          error.code === 'P2034' ||
          (error.code === 'P2010' &&
            (databaseCode === '40001' || databaseCode === '40P01'));
        if (!aborted) throw error;
        if (attempt === 3) {
          throw cartError(
            'CART_CONFLICT',
            'Cart could not be updated because of concurrent changes',
          );
        }
      }
    }
    throw cartError(
      'CART_CONFLICT',
      'Cart could not be updated because of concurrent changes',
    );
  }

  private async buildCartResponseInTransaction(
    tx: CartTransaction,
    identity: CartIdentityRow,
  ): Promise<CartResponse> {
    // The preliminary ownership lookup may precede a concurrent checkout.
    // Revalidate lifecycle using database time in this response's snapshot.
    const active = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "Cart"
       WHERE "id" = ${identity.id}::uuid
         AND "status" = 'ACTIVE'
         AND "expiresAt" > CURRENT_TIMESTAMP
    `);
    if (active.length === 0) return this.cartNotFound();
    const cart = await tx.cart.findUnique({
      where: { id: identity.id },
      include: {
        items: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          include: {
            variant: {
              include: {
                inventory: true,
                optionSelections: {
                  include: {
                    optionValue: { include: { option: true } },
                  },
                },
                product: {
                  include: {
                    category: true,
                    variants: {
                      where: { isActive: true, isDefault: true },
                      select: { id: true },
                      take: 1,
                    },
                    media: {
                      where: { mediaType: 'IMAGE' },
                      orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!cart) {
      return this.cartNotFound();
    }

    const items = await Promise.all(
      cart.items.map(async (item): Promise<CartItemResponse> => {
        const variant = item.variant;
        const catalogueAvailable =
          variant.isActive &&
          variant.product.status === 'ACTIVE' &&
          variant.product.category.status === 'ACTIVE';
        if (!catalogueAvailable) {
          return {
            itemId: item.publicId,
            variantId: variant.id,
            quantity: item.quantity,
            product: null,
            variant: null,
            fulfilmentType: null,
            pricing: publicPrice(null),
            lineTotal: null,
            availability: {
              status: 'UNAVAILABLE',
              stockCheckApplied: false,
              availableQuantity: null,
            },
          };
        }
        const price = await this.pricing.calculateVariantPriceInTransaction(
          tx,
          variant.id,
        );
        const stockCheckApplied =
          variant.product.fulfilmentType !== 'MADE_TO_ORDER';
        const availableQuantity = stockCheckApplied
          ? (variant.inventory?.quantityOnHand ?? 0) -
            (variant.inventory?.quantityReserved ?? 0)
          : null;
        const status: CartItemStatus =
          price.status === 'INSPECTION_REQUIRED'
            ? 'INSPECTION_REQUIRED'
            : stockCheckApplied && availableQuantity! < item.quantity
              ? 'INSUFFICIENT_STOCK'
              : 'AVAILABLE';
        const lineTotal =
          price.status === 'AVAILABLE'
            ? new Prisma.Decimal(price.unitPrice)
                .times(item.quantity)
                .toFixed(2)
            : null;
        const media =
          variant.product.variants.length > 0
            ? await publicMedia(
                variant.product.media,
                variant.product.id,
                this.storage,
                this.cloud,
              )
            : [];
        const primaryImage = media.find((image) => image.isPrimary) ?? media[0];

        return {
          itemId: item.publicId,
          variantId: variant.id,
          product: {
            name: variant.product.name,
            slug: variant.product.slug,
            metalCategory: variant.product.metalCategory,
            primaryImage: primaryImage
              ? { url: primaryImage.mediaUrl, altText: primaryImage.altText }
              : null,
          },
          variant: {
            sku: variant.sku,
            options: variant.optionSelections
              .map((selection) => ({
                name: selection.optionValue.option.name,
                value: selection.optionValue.value,
              }))
              .sort((a, b) => a.name.localeCompare(b.name)),
          },
          fulfilmentType: variant.product.fulfilmentType,
          quantity: item.quantity,
          pricing: publicPrice(price),
          lineTotal,
          availability: {
            status,
            stockCheckApplied,
            availableQuantity,
          },
        };
      }),
    );
    const pricingComplete = items.every((item) => item.lineTotal !== null);
    const subtotal = pricingComplete
      ? items
          .reduce(
            (total, item) => total.plus(item.lineTotal!),
            new Prisma.Decimal(0),
          )
          .toFixed(2)
      : null;

    return {
      cartId: cart.publicId,
      expiresAt: cart.expiresAt.toISOString(),
      currency: 'INR',
      items,
      maxItemQuantity: this.config.getOrThrow<number>('CART_MAX_ITEM_QUANTITY'),
      subtotal,
      pricingComplete,
      validForCheckoutHandoff:
        items.length > 0 &&
        pricingComplete &&
        items.every((item) => item.availability.status === 'AVAILABLE'),
    };
  }

  private async touchCart(tx: CartTransaction, cartId: string): Promise<void> {
    await tx.$executeRaw(Prisma.sql`
      UPDATE "Cart"
         SET "expiresAt" = CURRENT_TIMESTAMP + make_interval(days => ${this.ttlDays()}),
             "updatedAt" = CURRENT_TIMESTAMP
       WHERE "id" = ${cartId}::uuid
    `);
  }

  private assertQuantity(quantity: number): void {
    const maximum = this.config.getOrThrow<number>('CART_MAX_ITEM_QUANTITY');
    if (
      !Number.isSafeInteger(quantity) ||
      quantity <= 0 ||
      quantity > maximum
    ) {
      throw cartError(
        Number.isSafeInteger(quantity) && quantity > maximum
          ? 'QUANTITY_LIMIT_EXCEEDED'
          : 'INVALID_QUANTITY',
        `Cart item quantity must be an integer between 1 and ${maximum}`,
      );
    }
  }

  private tokenHashOrNotFound(token: string | undefined): Uint8Array {
    if (!token) {
      return this.cartNotFound();
    }
    return this.tokens.hash(token) ?? this.cartNotFound();
  }

  private cartNotFound(): never {
    throw cartError('CART_NOT_FOUND', 'Cart was not found or has expired');
  }

  private ttlDays(): number {
    return this.config.getOrThrow<number>('CART_TTL_DAYS');
  }

  private isUniqueConstraintViolation(error: unknown): boolean {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      return true;
    }
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
    const meta = error.meta as
      | { driverAdapterError?: { cause?: { originalCode?: string } } }
      | undefined;
    return (
      error.code === 'P2010' &&
      meta?.driverAdapterError?.cause?.originalCode === '23505'
    );
  }

  private emptyCartResponse(cart: CartIdentityRow): CartResponse {
    return {
      cartId: cart.publicId,
      expiresAt: cart.expiresAt.toISOString(),
      currency: 'INR',
      items: [],
      maxItemQuantity: this.config.getOrThrow<number>('CART_MAX_ITEM_QUANTITY'),
      subtotal: '0.00',
      pricingComplete: true,
      validForCheckoutHandoff: false,
    };
  }
}
