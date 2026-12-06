import {
  ConflictException,
  HttpStatus,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { EnvironmentVariables } from '../../config/environment.validation.js';
import { FulfilmentMethod, Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { CartService, type CartIdentityRow } from '../cart/cart.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { OrdersService } from '../orders/orders.service.js';
import {
  PricingService,
  type PriceBreakdown,
} from '../pricing/pricing.service.js';
import { publicPrice, type PublicPrice } from '../pricing/public-price.js';
import {
  CheckoutException,
  type CheckoutErrorCode,
} from './checkout.errors.js';
import {
  CheckoutAddressDto,
  CheckoutConfirmationRequestDto,
  CheckoutRequestDto,
} from './dto/checkout-request.dto.js';
import {
  CheckoutPriceAcknowledgementService,
  type PriceAcknowledgement,
} from './checkout-price-acknowledgement.service.js';

type CheckoutTransaction = Prisma.TransactionClient;

interface NormalizedContact {
  recipientName: string;
  email: string | null;
  phone: string;
}

interface NormalizedAddress {
  addressLine1: string;
  addressLine2: string | null;
  landmark: string | null;
  locality: string;
  city: string;
  district: string | null;
  state: string;
  postalCode: string;
  countryCode: string;
}

interface NormalizedCheckout {
  fulfilmentMethod: FulfilmentMethod;
  contact: NormalizedContact;
  deliveryAddress: NormalizedAddress | null;
}

interface CheckoutBlocker {
  code: CheckoutErrorCode;
  message: string;
}

export interface CheckoutPreviewItem {
  itemId: string;
  variantId: string;
  product: { name: string; slug: string } | null;
  variant: {
    sku: string;
    options: Array<{ name: string; value: string }>;
  } | null;
  fulfilmentType: 'READY_TO_SHIP' | 'MADE_TO_ORDER' | 'BOTH' | null;
  quantity: number;
  pricing: PublicPrice;
  lineTotal: string | null;
  availability: {
    status: 'AVAILABLE' | 'INSUFFICIENT_STOCK' | 'UNAVAILABLE';
    stockCheckApplied: boolean;
    availableQuantity: number | null;
  };
  errors: CheckoutBlocker[];
}

interface EvaluatedItem extends Omit<
  CheckoutPreviewItem,
  'product' | 'variant' | 'fulfilmentType' | 'pricing'
> {
  product: { name: string; slug: string };
  variant: { sku: string; options: Array<{ name: string; value: string }> };
  fulfilmentType: 'READY_TO_SHIP' | 'MADE_TO_ORDER' | 'BOTH';
  pricing: {
    status: 'AVAILABLE' | 'INSPECTION_REQUIRED';
    currency: 'INR';
    unitPrice: string | null;
    breakdown: PriceBreakdown | null;
  };
  productId: string;
  metalCategory: 'GOLD_9K' | 'GOLD_18K' | 'GOLD_22K' | 'GOLD_24K' | 'SILVER';
  netMetalWeight: Prisma.Decimal;
  weightUnit: 'MILLIGRAM' | 'GRAM' | 'KILOGRAM' | 'TROY_OUNCE' | 'CARAT';
}

export interface CheckoutPreviewResponse {
  cartId: string;
  currency: 'INR';
  fulfilmentMethod: FulfilmentMethod;
  contact: NormalizedContact;
  deliveryAddress: NormalizedAddress | null;
  items: CheckoutPreviewItem[];
  subtotal: string | null;
  total: string | null;
  pricingComplete: boolean;
  canConfirm: boolean;
  errors: CheckoutBlocker[];
  priceAcknowledgement: PriceAcknowledgement;
}

export interface PriceChangedResponse {
  code: 'PRICE_CHANGED';
  message: string;
  latestPricing: CheckoutPreviewResponse;
}

export interface OrderConfirmationResponse {
  orderId: string;
  orderStatus: 'AWAITING_PAYMENT' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED';
  paymentStatus: 'UNPAID' | 'PAID';
  fulfilmentMethod: FulfilmentMethod;
  contact: NormalizedContact;
  deliveryAddress: NormalizedAddress | null;
  currency: 'INR';
  subtotal: string;
  total: string;
  expiresAt: string;
  reservationExpiresAt: string | null;
  createdAt: string;
  items: Array<{
    productName: string;
    imageUrl?: string | null;
    sku: string;
    variant: Prisma.JsonValue;
    metalCategory: string;
    netMetalWeight: string;
    weightUnit: string;
    fulfilmentType: string;
    quantity: number;
    unitPrice: string;
    lineTotal: string;
  }>;
}

interface DatabaseExpiryRow {
  expiresAtIso: string;
}

interface DatabaseOrderTimesRow {
  expiresAtIso: string;
  reservationExpiresAtIso: string | null;
  createdAtIso: string;
}

const IDEMPOTENCY_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

@Injectable()
export class CheckoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly carts: CartService,
    private readonly pricing: PricingService,
    private readonly inventory: InventoryService,
    private readonly acknowledgements: CheckoutPriceAcknowledgementService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    @Optional() private readonly orders?: OrdersService,
  ) {}

  async preview(
    guestToken: string | undefined,
    input: CheckoutRequestDto,
    customerId?: string,
  ): Promise<CheckoutPreviewResponse> {
    const normalized = this.normalizeCheckout(input);
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const cart = customerId
            ? await this.carts.getCustomerCartForCheckout(tx, customerId)
            : await this.carts.getGuestCartForCheckout(tx, guestToken);
          const evaluated = await this.evaluateCart(tx, cart, false);
          const preview = this.toPreview(cart, normalized, evaluated);
          return {
            ...preview,
            priceAcknowledgement: await this.acknowledgements.issue(
              tx,
              cart.id,
              this.priceSnapshot(cart, evaluated, preview),
            ),
          };
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
          maxWait: 5_000,
          timeout: 30_000,
        },
      );
    } catch (error: unknown) {
      this.rethrowCartNotFound(error);
    }
  }

  async confirm(
    guestToken: string | undefined,
    idempotencyKey: string | undefined,
    input: CheckoutConfirmationRequestDto,
    customerId?: string,
  ): Promise<OrderConfirmationResponse | PriceChangedResponse> {
    if (!idempotencyKey || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      throw new CheckoutException(
        'INVALID_IDEMPOTENCY_KEY',
        'Idempotency-Key must be a client-generated UUIDv4',
        HttpStatus.BAD_REQUEST,
      );
    }
    const normalized = this.normalizeCheckout(input);
    const requestHash = this.requestHash(normalized);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const result = await this.confirmOnce(
          guestToken,
          idempotencyKey.toLowerCase(),
          requestHash,
          normalized,
          input.priceAcknowledgementToken,
          customerId,
        );
        return 'orderId' in result && this.orders
          ? await this.orders.withProductImages(result)
          : result;
      } catch (error: unknown) {
        if (this.isRetryableTransactionError(error) && attempt < 3) {
          continue;
        }
        this.rethrowCartNotFound(error);
      }
    }

    throw new CheckoutException(
      'CHECKOUT_CONFLICT',
      'Checkout could not be completed because of concurrent changes',
      HttpStatus.CONFLICT,
    );
  }

  private async confirmOnce(
    guestToken: string | undefined,
    idempotencyKey: string,
    requestHash: Uint8Array,
    normalized: NormalizedCheckout,
    priceAcknowledgementToken: string,
    customerId?: string,
  ): Promise<OrderConfirmationResponse | PriceChangedResponse> {
    return this.prisma.$transaction(
      async (tx) => {
        const cart = customerId
          ? await this.carts.lockCustomerCartForCheckout(tx, customerId)
          : await this.carts.lockGuestCartForCheckout(tx, guestToken);
        if (cart.status === 'CHECKED_OUT') {
          return this.resolveCompletedCheckout(
            tx,
            cart.id,
            idempotencyKey,
            requestHash,
          );
        }

        const evaluated = await this.evaluateCart(tx, cart, true);
        const preview = this.toPreview(cart, normalized, evaluated);
        if (!preview.canConfirm) {
          const first = preview.errors[0]!;
          throw new CheckoutException(
            first.code,
            first.message,
            HttpStatus.CONFLICT,
          );
        }

        const priceSnapshot = this.priceSnapshot(cart, evaluated, preview);
        const priceMatches = await this.acknowledgements.matches(
          tx,
          cart.id,
          priceAcknowledgementToken,
          priceSnapshot,
        );
        if (!priceMatches) {
          return {
            code: 'PRICE_CHANGED',
            message: 'Checkout pricing changed and must be reviewed again',
            latestPricing: {
              ...preview,
              priceAcknowledgement: await this.acknowledgements.issue(
                tx,
                cart.id,
                priceSnapshot,
              ),
            },
          };
        }

        const stockItems = evaluated
          .filter((item) => item.availability.stockCheckApplied)
          .sort((left, right) => left.variantId.localeCompare(right.variantId));
        const expiresAt = await this.checkoutExpiry(tx);
        const reservationExpiresAt = stockItems.length === 0 ? null : expiresAt;
        const orderId = randomUUID();
        const publicId = randomUUID();

        const address = this.addressColumns(normalized.deliveryAddress);
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "Order" (
            "id", "publicId", "cartId", "customerId", "status",
            "paymentStatus", "fulfilmentMethod", "recipientName", "email",
            "phone", "addressLine1", "addressLine2", "landmark", "locality",
            "city", "district", "state", "postalCode", "countryCode",
            "currencyCode", "subtotal", "total", "idempotencyKey",
            "idempotencyRequestHash", "expiresAt", "reservationExpiresAt",
            "createdAt", "updatedAt"
          ) VALUES (
            ${orderId}::uuid, ${publicId}::uuid, ${cart.id}::uuid,
            ${cart.customerId}::uuid,
            'AWAITING_PAYMENT', 'UNPAID',
            CAST(${normalized.fulfilmentMethod} AS "FulfilmentMethod"),
            ${normalized.contact.recipientName}, ${normalized.contact.email},
            ${normalized.contact.phone}, ${address.addressLine1},
            ${address.addressLine2}, ${address.landmark}, ${address.locality},
            ${address.city}, ${address.district}, ${address.state},
            ${address.postalCode}, ${address.countryCode}, 'INR',
            ${preview.subtotal}::numeric, ${preview.total}::numeric,
            ${idempotencyKey}::uuid, ${requestHash}, ${expiresAt.toISOString()}::timestamptz,
            ${reservationExpiresAt?.toISOString() ?? null}::timestamptz,
            CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
          )
        `);

        const orderItemIds = new Map<string, string>();
        for (const item of evaluated) {
          const orderItemId = randomUUID();
          orderItemIds.set(item.variantId, orderItemId);
          await tx.orderItem.create({
            data: {
              id: orderItemId,
              orderId,
              productId: item.productId,
              variantId: item.variantId,
              productName: item.product.name,
              sku: item.variant.sku,
              variantDisplay: {
                options: item.variant.options,
              } as Prisma.InputJsonValue,
              metalCategory: item.metalCategory,
              netMetalWeight: item.netMetalWeight,
              weightUnit: item.weightUnit,
              fulfilmentType: item.fulfilmentType,
              quantity: item.quantity,
              unitPrice: new Prisma.Decimal(item.pricing.unitPrice!),
              lineTotal: new Prisma.Decimal(item.lineTotal!),
              pricingBreakdown: item.pricing
                .breakdown as unknown as Prisma.InputJsonValue,
            },
          });
        }

        try {
          for (const item of stockItems) {
            await this.inventory.reserveInTransaction(tx, {
              variantId: item.variantId,
              quantity: item.quantity,
              referenceType: 'ORDER',
              referenceId: publicId,
              orderItemId: orderItemIds.get(item.variantId)!,
              expiresAt: reservationExpiresAt!,
            });
          }
        } catch (error: unknown) {
          if (error instanceof ConflictException) {
            throw new CheckoutException(
              'INSUFFICIENT_STOCK',
              'One or more items no longer have sufficient stock',
              HttpStatus.CONFLICT,
            );
          }
          throw error;
        }

        await this.carts.markCheckedOut(tx, cart.id);
        await tx.$executeRaw(Prisma.sql`
          DELETE FROM "CheckoutPriceAcknowledgement"
           WHERE "cartId" = ${cart.id}::uuid
        `);
        return this.loadOrderResponse(tx, orderId);
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: 5_000,
        timeout: 30_000,
      },
    );
  }

  private async evaluateCart(
    tx: CheckoutTransaction,
    cart: CartIdentityRow,
    lockCatalogue: boolean,
  ): Promise<EvaluatedItem[]> {
    if (lockCatalogue) {
      await tx.$queryRaw(Prisma.sql`
        SELECT v."id"
          FROM "CartItem" ci
          JOIN "ProductVariant" v ON v."id" = ci."variantId"
          JOIN "Product" p ON p."id" = v."productId"
          JOIN "Category" c ON c."id" = p."categoryId"
         WHERE ci."cartId" = ${cart.id}::uuid
         ORDER BY v."id"
         FOR SHARE OF v, p, c
      `);
    }

    const stored = await tx.cart.findUnique({
      where: { id: cart.id },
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
                product: { include: { category: true } },
              },
            },
          },
        },
      },
    });
    if (!stored) {
      throw new CheckoutException(
        'CART_NOT_FOUND',
        'Cart was not found or has expired',
        HttpStatus.NOT_FOUND,
      );
    }
    if (stored.items.length === 0) {
      throw new CheckoutException(
        'CART_EMPTY',
        'Cart must contain at least one item',
        HttpStatus.CONFLICT,
      );
    }

    const evaluated: EvaluatedItem[] = [];
    for (const item of stored.items) {
      const variant = item.variant;
      const errors: CheckoutBlocker[] = [];
      const productAvailable =
        variant.product.status === 'ACTIVE' &&
        variant.product.category.status === 'ACTIVE';
      const catalogueAvailable = productAvailable && variant.isActive;
      const price = catalogueAvailable
        ? await this.pricing.calculateVariantPriceInTransaction(tx, variant.id)
        : {
            status: 'INSPECTION_REQUIRED' as const,
            currency: 'INR' as const,
            unitPrice: null,
            breakdown: null,
          };
      if (!productAvailable) {
        errors.push({
          code: 'PRODUCT_UNAVAILABLE',
          message: 'A product is not currently available',
        });
      }
      if (!variant.isActive) {
        errors.push({
          code: 'VARIANT_UNAVAILABLE',
          message: 'A variant is not currently available',
        });
      }
      if (catalogueAvailable && price.status === 'INSPECTION_REQUIRED') {
        errors.push({
          code: 'PRICE_REQUIRES_INSPECTION',
          message: `${variant.sku} requires inspection or manual quotation`,
        });
      }

      const stockCheckApplied =
        variant.product.fulfilmentType !== 'MADE_TO_ORDER';
      const availableQuantity = stockCheckApplied
        ? (variant.inventory?.quantityOnHand ?? 0) -
          (variant.inventory?.quantityReserved ?? 0)
        : null;
      if (
        catalogueAvailable &&
        stockCheckApplied &&
        availableQuantity! < item.quantity
      ) {
        errors.push({
          code: 'INSUFFICIENT_STOCK',
          message: `${variant.sku} no longer has the requested quantity`,
        });
      }
      const lineTotal =
        price.status === 'AVAILABLE'
          ? new Prisma.Decimal(price.unitPrice).times(item.quantity).toFixed(2)
          : null;
      const options = variant.optionSelections
        .map((selection) => ({
          name: selection.optionValue.option.name,
          value: selection.optionValue.value,
        }))
        .sort((left, right) => left.name.localeCompare(right.name));

      evaluated.push({
        itemId: item.publicId,
        variantId: variant.id,
        productId: variant.productId,
        product: { name: variant.product.name, slug: variant.product.slug },
        variant: { sku: variant.sku, options },
        fulfilmentType: variant.product.fulfilmentType,
        metalCategory: variant.product.metalCategory,
        netMetalWeight: variant.netMetalWeight,
        weightUnit: variant.weightUnit,
        quantity: item.quantity,
        pricing: {
          status: price.status,
          currency: price.currency,
          unitPrice: price.unitPrice,
          breakdown: price.breakdown,
        },
        lineTotal,
        availability: {
          status:
            !productAvailable || !variant.isActive
              ? 'UNAVAILABLE'
              : stockCheckApplied && availableQuantity! < item.quantity
                ? 'INSUFFICIENT_STOCK'
                : 'AVAILABLE',
          stockCheckApplied,
          availableQuantity,
        },
        errors,
      });
    }
    return evaluated;
  }

  private toPreview(
    cart: CartIdentityRow,
    normalized: NormalizedCheckout,
    evaluated: EvaluatedItem[],
  ): Omit<CheckoutPreviewResponse, 'priceAcknowledgement'> {
    const pricingComplete = evaluated.every((item) => item.lineTotal !== null);
    const subtotal = pricingComplete
      ? evaluated
          .reduce(
            (total, item) => total.plus(item.lineTotal!),
            new Prisma.Decimal(0),
          )
          .toFixed(2)
      : null;
    const errors = evaluated.flatMap((item) => item.errors);
    return {
      cartId: cart.publicId,
      currency: 'INR',
      fulfilmentMethod: normalized.fulfilmentMethod,
      contact: normalized.contact,
      deliveryAddress: normalized.deliveryAddress,
      items: evaluated.map((item) => {
        const visible = item.availability.status !== 'UNAVAILABLE';
        return {
          itemId: item.itemId,
          variantId: item.variantId,
          quantity: item.quantity,
          product: visible ? item.product : null,
          variant: visible ? item.variant : null,
          fulfilmentType: visible ? item.fulfilmentType : null,
          pricing: visible ? publicPrice(item.pricing) : publicPrice(null),
          lineTotal: visible ? item.lineTotal : null,
          availability: visible
            ? item.availability
            : {
                status: 'UNAVAILABLE' as const,
                stockCheckApplied: false,
                availableQuantity: null,
              },
          errors: item.errors,
        };
      }),
      subtotal,
      total: subtotal,
      pricingComplete,
      canConfirm: pricingComplete && errors.length === 0,
      errors,
    };
  }

  private normalizeCheckout(input: CheckoutRequestDto): NormalizedCheckout {
    const contact: NormalizedContact = {
      recipientName: this.requiredText(
        input.contact.recipientName,
        'Recipient name',
        200,
        'INVALID_CONTACT',
      ),
      email: this.normalizeEmail(input.contact.email),
      phone: this.normalizePhone(input.contact.phone),
    };

    if (input.fulfilmentMethod === FulfilmentMethod.SHOWROOM_PICKUP) {
      if (input.deliveryAddress !== undefined) {
        throw new CheckoutException(
          'INVALID_ADDRESS',
          'Delivery address must not be supplied for showroom pickup',
          HttpStatus.BAD_REQUEST,
        );
      }
      return {
        fulfilmentMethod: input.fulfilmentMethod,
        contact,
        deliveryAddress: null,
      };
    }
    if (input.fulfilmentMethod !== FulfilmentMethod.HOME_DELIVERY) {
      throw new CheckoutException(
        'INVALID_FULFILMENT',
        'Fulfilment method is not supported',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!input.deliveryAddress) {
      throw new CheckoutException(
        'INVALID_ADDRESS',
        'Home delivery requires a delivery address',
        HttpStatus.BAD_REQUEST,
      );
    }
    return {
      fulfilmentMethod: input.fulfilmentMethod,
      contact,
      deliveryAddress: this.normalizeAddress(input.deliveryAddress),
    };
  }

  private normalizeAddress(input: CheckoutAddressDto): NormalizedAddress {
    const code = input.countryCode.trim().toUpperCase();
    if (!/^[A-Z]{2}$/u.test(code)) {
      throw new CheckoutException(
        'INVALID_ADDRESS',
        'Country code must be an ISO 3166-1 alpha-2 code',
        HttpStatus.BAD_REQUEST,
      );
    }
    return {
      addressLine1: this.requiredText(
        input.addressLine1,
        'Address line 1',
        200,
        'INVALID_ADDRESS',
      ),
      addressLine2: this.optionalText(
        input.addressLine2,
        'Address line 2',
        200,
        'INVALID_ADDRESS',
      ),
      landmark: this.optionalText(
        input.landmark,
        'Landmark',
        200,
        'INVALID_ADDRESS',
      ),
      locality: this.requiredText(
        input.locality,
        'Locality',
        120,
        'INVALID_ADDRESS',
      ),
      city: this.requiredText(input.city, 'City', 120, 'INVALID_ADDRESS'),
      district: this.optionalText(
        input.district,
        'District',
        120,
        'INVALID_ADDRESS',
      ),
      state: this.requiredText(input.state, 'State', 120, 'INVALID_ADDRESS'),
      postalCode: this.requiredText(
        input.postalCode,
        'Postal code',
        20,
        'INVALID_ADDRESS',
      ),
      countryCode: code,
    };
  }

  private normalizeEmail(value: string | undefined): string | null {
    if (value === undefined) return null;
    const email = value.trim().toLowerCase();
    if (
      email.length === 0 ||
      email.length > 320 ||
      !/^[^\s@]+@[^\s@]+$/u.test(email)
    ) {
      throw new CheckoutException(
        'INVALID_CONTACT',
        'Email address is invalid',
        HttpStatus.BAD_REQUEST,
      );
    }
    return email;
  }

  private normalizePhone(value: string): string {
    let phone = value.trim().replace(/[\s().-]/gu, '');
    if (phone.startsWith('00')) phone = `+${phone.slice(2)}`;
    if (!/^\+[1-9][0-9]{1,14}$/u.test(phone)) {
      throw new CheckoutException(
        'INVALID_CONTACT',
        'Phone must include a country code in E.164 format',
        HttpStatus.BAD_REQUEST,
      );
    }
    return phone;
  }

  private requiredText(
    value: string,
    field: string,
    maximum: number,
    code: 'INVALID_CONTACT' | 'INVALID_ADDRESS',
  ): string {
    const text = value.trim();
    if (text.length === 0 || text.length > maximum) {
      throw new CheckoutException(
        code,
        `${field} must contain between 1 and ${maximum} characters`,
        HttpStatus.BAD_REQUEST,
      );
    }
    return text;
  }

  private optionalText(
    value: string | undefined,
    field: string,
    maximum: number,
    code: 'INVALID_ADDRESS',
  ): string | null {
    return value === undefined
      ? null
      : this.requiredText(value, field, maximum, code);
  }

  private requestHash(input: NormalizedCheckout): Uint8Array {
    return createHash('sha256').update(JSON.stringify(input), 'utf8').digest();
  }

  private async checkoutExpiry(tx: CheckoutTransaction): Promise<Date> {
    const minutes = this.config.getOrThrow<number>(
      'CHECKOUT_RESERVATION_TTL_MINUTES',
    );
    const rows = await tx.$queryRaw<DatabaseExpiryRow[]>(Prisma.sql`
      SELECT to_char(
        (CURRENT_TIMESTAMP + (${minutes} * interval '1 minute')) AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
      ) AS "expiresAtIso"
    `);
    return new Date(rows[0]!.expiresAtIso);
  }

  private priceSnapshot(
    cart: CartIdentityRow,
    evaluated: EvaluatedItem[],
    preview: Omit<CheckoutPreviewResponse, 'priceAcknowledgement'>,
  ): unknown {
    return {
      cartId: cart.publicId,
      currency: preview.currency,
      subtotal: preview.subtotal,
      total: preview.total,
      items: [...evaluated]
        .sort((left, right) => left.itemId.localeCompare(right.itemId))
        .map((item) => ({
          itemId: item.itemId,
          productId: item.productId,
          variantId: item.variantId,
          product: item.product,
          variant: item.variant,
          fulfilmentType: item.fulfilmentType,
          metalCategory: item.metalCategory,
          netMetalWeight: item.netMetalWeight.toFixed(6),
          weightUnit: item.weightUnit,
          quantity: item.quantity,
          pricing: {
            status: item.pricing.status,
            unitPrice: item.pricing.unitPrice,
            breakdown: item.pricing.breakdown,
          },
          lineTotal: item.lineTotal,
        })),
    };
  }

  private addressColumns(address: NormalizedAddress | null) {
    return (
      address ?? {
        addressLine1: null,
        addressLine2: null,
        landmark: null,
        locality: null,
        city: null,
        district: null,
        state: null,
        postalCode: null,
        countryCode: null,
      }
    );
  }

  private async resolveCompletedCheckout(
    tx: CheckoutTransaction,
    cartId: string,
    idempotencyKey: string,
    requestHash: Uint8Array,
  ): Promise<OrderConfirmationResponse> {
    const order = await tx.order.findUnique({ where: { cartId } });
    if (!order) {
      throw new CheckoutException(
        'CHECKOUT_CONFLICT',
        'Checked-out cart has no associated order',
        HttpStatus.CONFLICT,
      );
    }
    if (order.idempotencyKey !== idempotencyKey) {
      throw new CheckoutException(
        'CART_ALREADY_CHECKED_OUT',
        'Cart has already been checked out',
        HttpStatus.CONFLICT,
      );
    }
    if (!Buffer.from(order.idempotencyRequestHash).equals(requestHash)) {
      throw new CheckoutException(
        'IDEMPOTENCY_CONFLICT',
        'Idempotency key was already used with different checkout details',
        HttpStatus.CONFLICT,
      );
    }
    return this.loadOrderResponse(tx, order.id);
  }

  private async loadOrderResponse(
    tx: CheckoutTransaction,
    orderId: string,
  ): Promise<OrderConfirmationResponse> {
    const order = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      include: {
        items: {
          orderBy: { id: 'asc' },
        },
      },
    });
    const timeRows = await tx.$queryRaw<DatabaseOrderTimesRow[]>(Prisma.sql`
      SELECT
        to_char(
          "expiresAt" AT TIME ZONE 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
        ) AS "expiresAtIso",
        CASE WHEN "reservationExpiresAt" IS NULL THEN NULL ELSE to_char(
          "reservationExpiresAt" AT TIME ZONE 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
        ) END AS "reservationExpiresAtIso",
        to_char(
          "createdAt" AT TIME ZONE 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
        ) AS "createdAtIso"
        FROM "Order"
       WHERE "id" = ${orderId}::uuid
    `);
    const times = timeRows[0]!;
    const deliveryAddress =
      order.fulfilmentMethod === 'HOME_DELIVERY'
        ? {
            addressLine1: order.addressLine1!,
            addressLine2: order.addressLine2,
            landmark: order.landmark,
            locality: order.locality!,
            city: order.city!,
            district: order.district,
            state: order.state!,
            postalCode: order.postalCode!,
            countryCode: order.countryCode!,
          }
        : null;
    return {
      orderId: order.publicId,
      orderStatus: order.status,
      paymentStatus: order.paymentStatus,
      fulfilmentMethod: order.fulfilmentMethod,
      contact: {
        recipientName: order.recipientName,
        email: order.email,
        phone: order.phone,
      },
      deliveryAddress,
      currency: 'INR',
      subtotal: order.subtotal.toFixed(2),
      total: order.total.toFixed(2),
      expiresAt: times.expiresAtIso,
      reservationExpiresAt: times.reservationExpiresAtIso,
      createdAt: times.createdAtIso,
      items: order.items.map((item) => ({
        productName: item.productName,
        sku: item.sku,
        variant: item.variantDisplay,
        metalCategory: item.metalCategory,
        netMetalWeight: item.netMetalWeight.toFixed(6),
        weightUnit: item.weightUnit,
        fulfilmentType: item.fulfilmentType,
        quantity: item.quantity,
        unitPrice: item.unitPrice.toFixed(2),
        lineTotal: item.lineTotal.toFixed(2),
      })),
    };
  }

  private rethrowCartNotFound(error: unknown): never {
    if (error instanceof CheckoutException) throw error;
    if (error instanceof NotFoundException) {
      throw new CheckoutException(
        'CART_NOT_FOUND',
        'Cart was not found or has expired',
        HttpStatus.NOT_FOUND,
      );
    }
    if (this.isRetryableTransactionError(error)) {
      throw new CheckoutException(
        'CHECKOUT_CONFLICT',
        'Checkout could not be completed because of concurrent changes',
        HttpStatus.CONFLICT,
      );
    }
    throw error;
  }

  private isRetryableTransactionError(error: unknown): boolean {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
    if (error.code === 'P2034') return true;
    const meta = error.meta as
      | {
          driverAdapterError?: { cause?: { originalCode?: string } };
        }
      | undefined;
    return (
      error.code === 'P2010' &&
      meta?.driverAdapterError?.cause?.originalCode === '40001'
    );
  }
}
