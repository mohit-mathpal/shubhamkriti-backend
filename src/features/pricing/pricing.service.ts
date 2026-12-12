import { Injectable } from '@nestjs/common';
import {
  Prisma,
  type MetalRate,
  type MetalCategory,
  type WeightUnit,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { catalogueStage } from '../catalogue/catalogue-timing.js';

export interface PriceComponentBreakdown {
  type: 'STONE' | 'LABOUR' | 'OTHER';
  name: string;
  amount: string;
}

export interface PriceBreakdown {
  pricingMode: 'FIXED' | 'DYNAMIC';
  fixedSellingPrice: string | null;
  metalRateId: string | null;
  metalRateAmount: string | null;
  metalRateBasisWeight: string | null;
  metalRateBasisUnit: WeightUnit | null;
  metalValue: string | null;
  makingCharge: string | null;
  components: PriceComponentBreakdown[];
}

export type VariantPriceResult =
  | {
      status: 'AVAILABLE';
      currency: 'INR';
      unitPrice: string;
      breakdown: PriceBreakdown;
    }
  | {
      status: 'INSPECTION_REQUIRED';
      currency: 'INR';
      unitPrice: null;
      breakdown: null;
      reason:
        'PRICING_CONFIGURATION_UNAVAILABLE' | 'CURRENT_METAL_RATE_UNAVAILABLE';
    };

type PricingClient = Pick<
  Prisma.TransactionClient,
  'productVariant' | '$queryRaw'
>;

export const variantPriceInputSelect = {
  netMetalWeight: true,
  weightUnit: true,
  pricing: { select: { pricingMode: true, fixedSellingPrice: true } },
  priceComponents: {
    orderBy: { id: 'asc' },
    select: { componentType: true, name: true, amount: true },
  },
} satisfies Prisma.ProductVariantSelect;

export const productPriceInputSelect = {
  metalCategory: true,
  makingChargeRule: { select: { method: true, chargeValue: true } },
} satisfies Prisma.ProductSelect;

type PriceInputs = Prisma.ProductVariantGetPayload<{
  select: typeof variantPriceInputSelect;
}> & {
  product: Prisma.ProductGetPayload<{ select: typeof productPriceInputSelect }>;
};

type PriceMetalRate = Pick<
  MetalRate,
  'id' | 'rateAmount' | 'basisWeight' | 'basisUnit'
>;

export function currentMetalRateQuery(category: Prisma.Sql) {
  return Prisma.sql`
    SELECT "id", "metalCategory", "rateAmount", "currencyCode", "basisWeight",
           "basisUnit", "effectiveAt" AT TIME ZONE 'UTC' AS "effectiveAt",
           "recordedAt" AT TIME ZONE 'UTC' AS "recordedAt", "recordedByStaffId", "note"
      FROM "MetalRate"
     WHERE "metalCategory" = ${category}
       AND "currencyCode" = 'INR'
       AND "effectiveAt" <= CURRENT_TIMESTAMP
     ORDER BY "effectiveAt" DESC, "recordedAt" DESC, "id" DESC
     LIMIT 1
  `;
}

@Injectable()
export class PricingService {
  constructor(private readonly prisma: PrismaService) {}

  async calculateVariantPrice(variantId: string): Promise<VariantPriceResult> {
    return this.calculateVariantPriceWithClient(this.prisma, variantId);
  }

  async calculateVariantPriceInTransaction(
    tx: Prisma.TransactionClient,
    variantId: string,
  ): Promise<VariantPriceResult> {
    return this.calculateVariantPriceWithClient(tx, variantId);
  }

  /** Inputs must have been selected with tx, in the same repeatable-read snapshot. */
  async calculateProjectedVariantPrices(
    tx: Prisma.TransactionClient,
    variants: (PriceInputs & { id: string })[],
  ): Promise<ReadonlyMap<string, VariantPriceResult>> {
    const categories = new Set<MetalCategory>();
    for (const variant of variants) {
      if (this.needsMetalRate(variant))
        categories.add(variant.product.metalCategory);
    }
    const rates = categories.size
      ? await catalogueStage('metalRates', () =>
          this.currentMetalRates(tx, categories),
        )
      : [];
    const byCategory = new Map(rates.map((rate) => [rate.metalCategory, rate]));
    return new Map(
      variants.map((variant) => [
        variant.id,
        this.priceFromInputs(
          variant,
          byCategory.get(variant.product.metalCategory),
        ),
      ]),
    );
  }

  private async calculateVariantPriceWithClient(
    client: PricingClient,
    variantId: string,
  ): Promise<VariantPriceResult> {
    const variant = await client.productVariant.findUnique({
      where: { id: variantId },
      select: {
        ...variantPriceInputSelect,
        product: { select: productPriceInputSelect },
      },
    });
    const rate =
      variant && this.needsMetalRate(variant)
        ? await this.currentMetalRate(client, variant.product.metalCategory)
        : undefined;
    return this.priceFromInputs(variant, rate);
  }

  private needsMetalRate(variant: PriceInputs): boolean {
    return (
      variant.pricing?.pricingMode === 'DYNAMIC' &&
      !!variant.product.makingChargeRule
    );
  }

  priceFromInputs(
    variant: PriceInputs | null,
    metalRate: PriceMetalRate | null | undefined,
  ): VariantPriceResult {
    if (!variant?.pricing) {
      return this.inspectionRequired('PRICING_CONFIGURATION_UNAVAILABLE');
    }

    if (variant.pricing.pricingMode === 'FIXED') {
      if (!variant.pricing.fixedSellingPrice) {
        return this.inspectionRequired('PRICING_CONFIGURATION_UNAVAILABLE');
      }
      const fixedSellingPrice = this.money(variant.pricing.fixedSellingPrice);
      return {
        status: 'AVAILABLE',
        currency: 'INR',
        unitPrice: fixedSellingPrice,
        breakdown: {
          pricingMode: 'FIXED',
          fixedSellingPrice,
          metalRateId: null,
          metalRateAmount: null,
          metalRateBasisWeight: null,
          metalRateBasisUnit: null,
          metalValue: null,
          makingCharge: null,
          components: [],
        },
      };
    }

    const makingChargeRule = variant.product.makingChargeRule;
    if (!makingChargeRule || variant.netMetalWeight.lte(0)) {
      return this.inspectionRequired('PRICING_CONFIGURATION_UNAVAILABLE');
    }

    if (!metalRate) {
      return this.inspectionRequired('CURRENT_METAL_RATE_UNAVAILABLE');
    }

    const netWeightGrams = this.toGrams(
      variant.netMetalWeight,
      variant.weightUnit,
    );
    const basisWeightGrams = this.toGrams(
      metalRate.basisWeight,
      metalRate.basisUnit,
    );
    const metalValue = netWeightGrams
      .dividedBy(basisWeightGrams)
      .times(metalRate.rateAmount);
    const makingCharge = this.calculateMakingCharge(
      makingChargeRule.method,
      makingChargeRule.chargeValue,
      netWeightGrams,
      metalValue,
    );
    const componentTotal = variant.priceComponents.reduce(
      (total, component) => total.plus(component.amount),
      new Prisma.Decimal(0),
    );
    const unitPrice = metalValue.plus(makingCharge).plus(componentTotal);

    return {
      status: 'AVAILABLE',
      currency: 'INR',
      unitPrice: this.money(unitPrice),
      breakdown: {
        pricingMode: 'DYNAMIC',
        fixedSellingPrice: null,
        metalRateId: metalRate.id,
        metalRateAmount: metalRate.rateAmount.toFixed(6),
        metalRateBasisWeight: metalRate.basisWeight.toFixed(6),
        metalRateBasisUnit: metalRate.basisUnit,
        metalValue: this.money(metalValue),
        makingCharge: this.money(makingCharge),
        components: variant.priceComponents.map((component) => ({
          type: component.componentType,
          name: component.name,
          amount: this.money(component.amount),
        })),
      },
    };
  }

  // Shared by pricing and Admin inspection; database time and ordering are authoritative.
  async currentMetalRate(
    client: Pick<Prisma.TransactionClient, '$queryRaw'>,
    metalCategory: MetalCategory,
  ): Promise<MetalRate | null> {
    const rows = await client.$queryRaw<MetalRate[]>(
      currentMetalRateQuery(
        Prisma.sql`CAST(${metalCategory} AS "MetalCategory")`,
      ),
    );
    return rows[0] ?? null;
  }

  private currentMetalRates(
    client: Pick<Prisma.TransactionClient, '$queryRaw'>,
    categories: Set<MetalCategory>,
  ): Promise<MetalRate[]> {
    const values = [...categories].map(
      (category) => Prisma.sql`(CAST(${category} AS "MetalCategory"))`,
    );
    // One indexed probe per requested metal in one statement. Keep the same
    // database-time cutoff and tie-breaking as the single-variant path.
    return client.$queryRaw<MetalRate[]>(Prisma.sql`
      SELECT rate.*
        FROM (VALUES ${Prisma.join(values)}) AS wanted(category)
        CROSS JOIN LATERAL (${currentMetalRateQuery(Prisma.sql`wanted.category`)}) rate
    `);
  }

  private calculateMakingCharge(
    method: 'FIXED_PER_PIECE' | 'PER_GRAM' | 'PERCENTAGE_OF_METAL_VALUE',
    chargeValue: Prisma.Decimal,
    netWeightGrams: Prisma.Decimal,
    metalValue: Prisma.Decimal,
  ): Prisma.Decimal {
    switch (method) {
      case 'FIXED_PER_PIECE':
        return chargeValue;
      case 'PER_GRAM':
        return netWeightGrams.times(chargeValue);
      case 'PERCENTAGE_OF_METAL_VALUE':
        return metalValue.times(chargeValue).dividedBy(100);
    }
  }

  private toGrams(weight: Prisma.Decimal, unit: WeightUnit): Prisma.Decimal {
    switch (unit) {
      case 'MILLIGRAM':
        return weight.dividedBy(1_000);
      case 'GRAM':
        return weight;
      case 'KILOGRAM':
        return weight.times(1_000);
      case 'TROY_OUNCE':
        return weight.times('31.1034768');
      case 'CARAT':
        return weight.times('0.2');
    }
  }

  private money(value: Prisma.Decimal): string {
    return value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2);
  }

  private inspectionRequired(
    reason:
      'PRICING_CONFIGURATION_UNAVAILABLE' | 'CURRENT_METAL_RATE_UNAVAILABLE',
  ): VariantPriceResult {
    return {
      status: 'INSPECTION_REQUIRED',
      currency: 'INR',
      unitPrice: null,
      breakdown: null,
      reason,
    };
  }
}
