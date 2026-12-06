import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance, type ClassConstructor } from 'class-transformer';
import { validate } from 'class-validator';
import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../auth/audit.service.js';
import { requirePricingPermission } from '../auth/pricing-access.js';
import { PERMISSIONS } from '../auth/rbac.constants.js';
import type {
  AuthenticatedPrincipal,
  RequestContext,
} from '../auth/auth.types.js';
import { PricingService } from '../pricing/pricing.service.js';
import {
  AdminMakingChargeDto,
  UpdateMakingChargeDto,
  ConfigurePricingDto,
  ListPricingItemsDto,
  PriceComponentDto,
  StoneDto,
  UpdatePriceComponentDto,
  UpdateStoneDto,
} from './admin-pricing.dto.js';

type Tx = Prisma.TransactionClient;
interface Change<T> {
  targetType: string;
  targetId: string;
  before: unknown;
  after: unknown;
  result: T;
}
const include = {
  pricing: true,
  product: { include: { makingChargeRule: true } },
} as const;

@Injectable()
export class AdminPricingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingService,
    private readonly audit: AuditService,
  ) {}

  private async validated<T extends object>(
    type: ClassConstructor<T>,
    input: T,
  ): Promise<void> {
    const errors = await validate(plainToInstance(type, input), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    if (errors.length)
      throw new BadRequestException('Invalid pricing configuration fields');
  }

  private async variant(tx: Tx, productId: string, variantId: string) {
    const variant = await tx.productVariant.findFirst({
      where: { id: variantId, productId },
      include,
    });
    if (!variant) throw new NotFoundException('Variant not found for product');
    return variant;
  }

  private async mutate<T>(
    productId: string,
    variantId: string,
    event: string,
    actor: AuthenticatedPrincipal,
    context: RequestContext | undefined,
    work: (tx: Tx) => Promise<Change<T>>,
  ): Promise<T> {
    requirePricingPermission(actor, PERMISSIONS.PRICING_UPDATE);
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Match catalogue mutation serialization. Exclusive parent locks conflict with
        // checkout's FOR SHARE, including when only a child pricing record changes.
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(41001)::text`;
        await tx.$queryRaw(
          Prisma.sql`SELECT v."id" FROM "ProductVariant" v JOIN "Product" p ON p."id" = v."productId" WHERE v."id" = ${variantId}::uuid AND p."id" = ${productId}::uuid FOR UPDATE OF v, p`,
        );
        const variant = await this.variant(tx, productId, variantId);
        if (variant.product.status === 'ARCHIVED')
          throw new ConflictException('Archived products cannot be edited');
        const change = await work(tx);
        await this.audit.recordWith(tx, {
          eventType: `pricing.${event}`,
          actorSubjectType: 'ADMIN',
          actorAdminUserId: actor.subjectId,
          sessionId: actor.sessionId,
          targetType: change.targetType,
          targetId: change.targetId,
          context,
          metadata: JSON.parse(
            JSON.stringify({
              productId,
              variantId,
              before: change.before,
              after: change.after,
            }),
          ) as Prisma.InputJsonValue,
        });
        return change.result;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2025')
          throw new NotFoundException('Pricing record not found');
        if (['P2002', 'P2003', 'P2004', 'P2034'].includes(error.code))
          throw new ConflictException(
            'Pricing operation conflicts with existing data or constraints',
          );
      }
      throw error;
    }
  }

  private configuration(
    variant: Awaited<ReturnType<AdminPricingService['variant']>>,
  ) {
    return {
      productId: variant.productId,
      variantId: variant.id,
      metalCategory: variant.product.metalCategory,
      netMetalWeight: variant.netMetalWeight.toFixed(6),
      weightUnit: variant.weightUnit,
      pricing: variant.pricing,
      makingChargeRule: variant.product.makingChargeRule,
      makingChargeVersion: this.makingChargeVersion(
        variant.product.makingChargeRule,
      ),
      makingChargeScope: 'PRODUCT' as const,
      stonePricingSource: 'STONE_PRICE_COMPONENTS_ONLY' as const,
    };
  }

  private makingChargeVersion(
    rule: Awaited<
      ReturnType<AdminPricingService['variant']>
    >['product']['makingChargeRule'],
  ): string {
    return createHash('sha256')
      .update(
        JSON.stringify(
          rule
            ? {
                id: rule.id,
                updatedAt: rule.updatedAt,
                method: rule.method,
                chargeValue: rule.chargeValue.toFixed(6),
                currencyCode: rule.currencyCode,
              }
            : null,
        ),
      )
      .digest('hex');
  }

  get(productId: string, variantId: string) {
    return this.prisma.$transaction(
      async (tx) =>
        this.configuration(await this.variant(tx, productId, variantId)),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  preview(productId: string, variantId: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const variant = await this.variant(tx, productId, variantId);
        const result = await this.pricing.calculateVariantPriceInTransaction(
          tx,
          variantId,
        );
        return {
          productId,
          variantId,
          pricingMode: variant.pricing?.pricingMode ?? null,
          metalCategory: variant.product.metalCategory,
          netMetalWeight: variant.netMetalWeight.toFixed(6),
          weightUnit: variant.weightUnit,
          makingChargeRule: variant.product.makingChargeRule,
          stonePricingSource: 'STONE_PRICE_COMPONENTS_ONLY',
          ...result,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private checkMaking(input: AdminMakingChargeDto) {
    if (
      input.method === 'PERCENTAGE_OF_METAL_VALUE' &&
      new Prisma.Decimal(input.chargeValue).gt(100)
    )
      throw new BadRequestException(
        'Making percentage must be between 0 and 100',
      );
  }

  async configure(
    productId: string,
    variantId: string,
    input: ConfigurePricingDto,
    actor: AuthenticatedPrincipal,
    context?: RequestContext,
  ) {
    await this.validated(ConfigurePricingDto, input);
    if (
      input.pricingMode === 'FIXED' &&
      new Prisma.Decimal(input.fixedSellingPrice!).lte(0)
    )
      throw new BadRequestException('Fixed selling price must be positive');
    if (
      input.pricingMode === 'DYNAMIC' &&
      input.fixedSellingPrice !== undefined
    )
      throw new BadRequestException(
        'Dynamic pricing cannot specify a fixed price',
      );
    if (input.makingChargeRule) this.checkMaking(input.makingChargeRule);
    if (input.components) {
      const keys = input.components.map(
        (c) => `${c.componentType}:${c.name.toLowerCase()}`,
      );
      if (new Set(keys).size !== keys.length)
        throw new ConflictException('Duplicate component type and name');
    }
    return this.mutate(
      productId,
      variantId,
      'configuration.updated',
      actor,
      context,
      async (tx) => {
        const variant = await this.variant(tx, productId, variantId);
        if (
          input.makingChargeRule &&
          input.expectedMakingChargeVersion !==
            this.makingChargeVersion(variant.product.makingChargeRule)
        ) {
          throw new ConflictException({
            code: 'MAKING_CHARGE_CONFLICT',
            message:
              'Product making charges changed. Refresh pricing configuration and review the latest values before saving.',
          });
        }
        const before = {
          ...this.configuration(variant),
          components: await tx.variantPriceComponent.findMany({
            where: { variantId },
            orderBy: { id: 'asc' },
          }),
        };
        if (input.pricingMode === 'DYNAMIC') {
          if (variant.netMetalWeight.lte(0))
            throw new BadRequestException(
              'Dynamic pricing requires positive net metal weight',
            );
          if (!input.makingChargeRule && !variant.product.makingChargeRule)
            throw new ConflictException(
              'Dynamic pricing requires a product making-charge rule',
            );
        }
        if (input.makingChargeRule) {
          const { ...rule } = input.makingChargeRule;
          await tx.productMakingChargeRule.upsert({
            where: { productId },
            create: { productId, ...rule },
            update: rule,
          });
        }
        const data = {
          pricingMode: input.pricingMode,
          currencyCode: 'INR',
          fixedSellingPrice:
            input.pricingMode === 'FIXED'
              ? new Prisma.Decimal(input.fixedSellingPrice!)
              : null,
        };
        const row = await tx.variantPricing.upsert({
          where: { variantId },
          create: { variantId, ...data },
          update: data,
        });
        if (input.components) {
          await tx.variantPriceComponent.deleteMany({ where: { variantId } });
          if (input.components.length)
            await tx.variantPriceComponent.createMany({
              data: input.components.map(
                ({ componentType, name, amount, currencyCode }) => ({
                  variantId,
                  componentType,
                  name,
                  amount,
                  currencyCode,
                }),
              ),
            });
        }
        const result = this.configuration(
          await this.variant(tx, productId, variantId),
        );
        const after = {
          ...result,
          components: await tx.variantPriceComponent.findMany({
            where: { variantId },
            orderBy: { id: 'asc' },
          }),
        };
        return {
          targetType: 'VariantPricing',
          targetId: row.id,
          before,
          after,
          result,
        };
      },
    );
  }

  async makingCharges(productId: string, variantId: string) {
    return (await this.get(productId, variantId)).makingChargeRule;
  }

  async saveMakingCharges(
    productId: string,
    variantId: string,
    input: UpdateMakingChargeDto,
    actor: AuthenticatedPrincipal,
    context?: RequestContext,
  ) {
    await this.validated(UpdateMakingChargeDto, input);
    this.checkMaking(input);
    return this.mutate(
      productId,
      variantId,
      'making_charge.updated',
      actor,
      context,
      async (tx) => {
        const before = await tx.productMakingChargeRule.findUnique({
          where: { productId },
        });
        if (
          input.expectedMakingChargeVersion !== this.makingChargeVersion(before)
        ) {
          throw new ConflictException({
            code: 'MAKING_CHARGE_CONFLICT',
            message:
              'Product making charges changed. Refresh pricing configuration and review the latest values before saving.',
          });
        }
        const { expectedMakingChargeVersion: _version, ...data } = input;
        const after = await tx.productMakingChargeRule.upsert({
          where: { productId },
          create: { productId, ...data },
          update: data,
        });
        return {
          targetType: 'ProductMakingChargeRule',
          targetId: after.id,
          before,
          after,
          result: after,
        };
      },
    );
  }

  async components(
    productId: string,
    variantId: string,
    query: ListPricingItemsDto,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        await this.variant(tx, productId, variantId);
        const items = await tx.variantPriceComponent.findMany({
          where: { variantId },
          orderBy: { id: 'asc' },
          skip: (query.page - 1) * query.limit,
          take: query.limit,
        });
        const total = await tx.variantPriceComponent.count({
          where: { variantId },
        });
        return { items, total, page: query.page, limit: query.limit };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async saveComponent(
    productId: string,
    variantId: string,
    id: string | undefined,
    input: PriceComponentDto | UpdatePriceComponentDto,
    actor: AuthenticatedPrincipal,
    context?: RequestContext,
  ) {
    await this.validated(
      id ? UpdatePriceComponentDto : PriceComponentDto,
      input,
    );
    return this.mutate(
      productId,
      variantId,
      id ? 'component.updated' : 'component.created',
      actor,
      context,
      async (tx) => {
        const before = id
          ? await tx.variantPriceComponent.findFirst({
              where: { id, variantId },
            })
          : null;
        if (id && !before)
          throw new NotFoundException('Component not found for variant');
        const componentType = input.componentType ?? before!.componentType;
        const name = input.name ?? before!.name;
        if (
          await tx.variantPriceComponent.findFirst({
            where: {
              variantId,
              componentType,
              name: { equals: name, mode: 'insensitive' },
              ...(id ? { id: { not: id } } : {}),
            },
          })
        )
          throw new ConflictException('Component type and name already exist');
        const after = id
          ? await tx.variantPriceComponent.update({
              where: { id },
              data: input,
            })
          : await tx.variantPriceComponent.create({
              data: {
                variantId,
                componentType,
                name,
                amount: (input as PriceComponentDto).amount,
                currencyCode: input.currencyCode,
              },
            });
        return {
          targetType: 'VariantPriceComponent',
          targetId: after.id,
          before,
          after,
          result: after,
        };
      },
    );
  }

  removeComponent(
    productId: string,
    variantId: string,
    id: string,
    actor: AuthenticatedPrincipal,
    context?: RequestContext,
  ) {
    return this.mutate(
      productId,
      variantId,
      'component.removed',
      actor,
      context,
      async (tx) => {
        const before = await tx.variantPriceComponent.findFirst({
          where: { id, variantId },
        });
        if (!before)
          throw new NotFoundException('Component not found for variant');
        await tx.variantPriceComponent.delete({ where: { id } });
        return {
          targetType: 'VariantPriceComponent',
          targetId: id,
          before,
          after: null,
          result: { id },
        };
      },
    );
  }

  async stones(
    productId: string,
    variantId: string,
    query: ListPricingItemsDto,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        await this.variant(tx, productId, variantId);
        const items = await tx.variantStone.findMany({
          where: { variantId },
          include: { diamond: true },
          orderBy: { id: 'asc' },
          skip: (query.page - 1) * query.limit,
          take: query.limit,
        });
        const total = await tx.variantStone.count({ where: { variantId } });
        return { items, total, page: query.page, limit: query.limit };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async saveStone(
    productId: string,
    variantId: string,
    id: string | undefined,
    input: StoneDto | UpdateStoneDto,
    actor: AuthenticatedPrincipal,
    context?: RequestContext,
  ) {
    await this.validated(id ? UpdateStoneDto : StoneDto, input);
    return this.mutate(
      productId,
      variantId,
      id ? 'stone.updated' : 'stone.created',
      actor,
      context,
      async (tx) => {
        const before = id
          ? await tx.variantStone.findFirst({
              where: { id, variantId },
              include: { diamond: true },
            })
          : null;
        if (id && !before)
          throw new NotFoundException('Stone not found for variant');
        if (
          before?.isCatalogueStone &&
          Object.entries(input).some(
            ([key, value]) => key !== 'diamond' && value !== undefined,
          )
        )
          throw new BadRequestException(
            'Edit the selected stone and its weight in the catalogue',
          );
        const weight =
          input.totalStoneWeight === undefined
            ? (before?.totalStoneWeight ?? null)
            : input.totalStoneWeight;
        const unit =
          input.weightUnit === undefined
            ? (before?.weightUnit ?? null)
            : input.weightUnit;
        if (
          (weight === null) !== (unit === null) ||
          (weight !== null && new Prisma.Decimal(weight).lte(0))
        )
          throw new BadRequestException(
            'Stone weight must be positive and paired with a supported unit',
          );
        const { diamond, ...data } = input;
        const stone = id
          ? await tx.variantStone.update({ where: { id }, data })
          : await tx.variantStone.create({
              data: { variantId, ...(data as Omit<StoneDto, 'diamond'>) },
            });
        if (diamond === null)
          await tx.diamondSpecification.deleteMany({
            where: { variantStoneId: stone.id },
          });
        else if (diamond) {
          const { ...specification } = diamond;
          await tx.diamondSpecification.upsert({
            where: { variantStoneId: stone.id },
            create: { variantStoneId: stone.id, ...specification },
            update: {
              ...specification,
              otherGradingInformation: diamond.otherGradingInformation ?? null,
            },
          });
        }
        const after = await tx.variantStone.findUniqueOrThrow({
          where: { id: stone.id },
          include: { diamond: true },
        });
        return {
          targetType: 'VariantStone',
          targetId: stone.id,
          before,
          after,
          result: after,
        };
      },
    );
  }

  removeStone(
    productId: string,
    variantId: string,
    id: string,
    actor: AuthenticatedPrincipal,
    context?: RequestContext,
  ) {
    return this.mutate(
      productId,
      variantId,
      'stone.removed',
      actor,
      context,
      async (tx) => {
        const before = await tx.variantStone.findFirst({
          where: { id, variantId },
          include: { diamond: true },
        });
        if (!before) throw new NotFoundException('Stone not found for variant');
        if (before.isCatalogueStone)
          throw new BadRequestException(
            'Remove the selected stone in the catalogue',
          );
        await tx.variantStone.delete({ where: { id } });
        return {
          targetType: 'VariantStone',
          targetId: id,
          before,
          after: null,
          result: { id },
        };
      },
    );
  }
}
