import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance, type ClassConstructor } from 'class-transformer';
import { validate } from 'class-validator';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../auth/audit.service.js';
import type { AuthenticatedPrincipal } from '../auth/auth.types.js';
import { hasPricingPermission } from '../auth/pricing-access.js';
import { PERMISSIONS, isSupportedStaffRole } from '../auth/rbac.constants.js';
import { authorizeCataloguePricing } from './catalogue-pricing.guard.js';
import { discoveryFilters, familyMetals } from './catalogue-filters.js';
import {
  birthstoneOption,
  catalogueOptions,
  catalogueStoneSelect,
  ringSizeOption,
} from './catalogue-options.js';
import type { MetalCategory } from '../../generated/prisma/enums.js';
import type { StoredImage } from './image-storage.service.js';
import {
  checkMediaDeadline,
  mediaTransactionOptions,
} from './media-deadline.js';
import {
  CategoryDto,
  UpdateCategoryDto,
  ProductDto,
  UpdateProductDto,
  VariantDto,
  UpdateVariantDto,
  MediaDto,
  UpdateMediaDto,
  ListProductsDto,
  JewelleryGroupDto,
  UpdateJewelleryGroupDto,
} from './catalogue.dto.js';

const canReadPricing = (actor?: AuthenticatedPrincipal) =>
  hasPricingPermission(actor, PERMISSIONS.PRICING_READ);
const inventoryBalance = {
  select: { quantityOnHand: true, quantityReserved: true },
};
const variantDetails = (actor?: AuthenticatedPrincipal) => ({
  pricing: canReadPricing(actor),
  optionSelections: true,
  inventory: inventoryBalance,
  stones: catalogueStoneSelect,
});
const details = (actor?: AuthenticatedPrincipal) => ({
  variants: {
    include: variantDetails(actor),
  },
  media: { orderBy: { displayOrder: 'asc' as const } },
  options: { include: { values: true } },
  makingChargeRule: canReadPricing(actor),
  category: true,
  jewelleryGroups: {
    orderBy: [
      { displayOrder: 'asc' as const },
      { name: 'asc' as const },
      { id: 'asc' as const },
    ],
  },
});

function isUniqueField(
  error: Prisma.PrismaClientKnownRequestError,
  field: 'sku' | 'slug',
) {
  const indexes =
    field === 'sku' ? ['ProductVariant_sku_key'] : ['Product_slug_key'];
  const matches = (target: unknown) =>
    Array.isArray(target)
      ? target.length === 1 && target[0] === field
      : target === field || indexes.includes(String(target));
  // The PostgreSQL driver adapter may report an index rather than field names.
  const adapter = error.meta?.driverAdapterError as
    | { cause?: { constraint?: { fields?: string[]; index?: string } } }
    | undefined;
  const constraint = adapter?.cause?.constraint;
  return (
    matches(error.meta?.target) ||
    matches(constraint?.fields) ||
    matches(constraint?.index)
  );
}

@Injectable()
export class CatalogueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private initialInventory(
    quantity: number | undefined,
    fulfilmentType: string,
    actor: AuthenticatedPrincipal,
  ): Prisma.InventoryCreateWithoutVariantInput | undefined {
    if (quantity === undefined) return undefined;
    if (
      !actor.permissions.has(PERMISSIONS.INVENTORY_READ) ||
      !actor.permissions.has(PERMISSIONS.INVENTORY_ADJUST)
    )
      throw new ForbiddenException(
        'Setting initial stock requires inventory.read and inventory.adjust',
      );
    if (fulfilmentType === 'MADE_TO_ORDER') {
      if (quantity > 0)
        throw new BadRequestException(
          'Made-to-order variants do not track stock quantities',
        );
      return undefined;
    }
    return {
      quantityOnHand: quantity,
      quantityReserved: 0,
      ...(quantity > 0
        ? {
            movements: {
              create: {
                movementType: 'STOCK_IN',
                quantity,
                quantityBefore: 0,
                quantityAfter: quantity,
                reason: 'Initial stock on variant creation',
                actorStaffId: actor.subjectId,
              },
            },
          }
        : {}),
    };
  }

  private async validated<T extends object>(
    type: ClassConstructor<T>,
    input: T,
  ): Promise<void> {
    const errors = await validate(plainToInstance(type, input), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    if (errors.length)
      throw new BadRequestException('Invalid catalogue configuration fields');
  }

  private async mutate<T>(
    actor: AuthenticatedPrincipal,
    event: string,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
    fields: { sku?: string; slug?: string } = {},
  ): Promise<T> {
    if (
      actor.subjectType !== 'ADMIN' ||
      !actor.roleCodes?.some(isSupportedStaffRole)
    )
      throw new ForbiddenException('An approved staff role is required');
    try {
      const mediaMutation = event.startsWith('media.');
      const options = mediaMutation ? mediaTransactionOptions() : undefined;
      return await this.prisma.$transaction(async (tx) => {
        // Serialize catalogue mutations, including hierarchy checks and default/primary switches.
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(41001)::text`;
        if (mediaMutation) checkMediaDeadline();
        const result = await work(tx);
        await this.audit.recordWith(tx, {
          eventType: `catalogue.${event}`,
          actorSubjectType: 'ADMIN',
          actorAdminUserId: actor.subjectId,
          sessionId: actor.sessionId,
          targetType: event.split('.')[0],
          targetId: (result as { id?: string }).id,
        });
        return result;
      }, options);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002') {
          for (const field of ['sku', 'slug'] as const) {
            if (fields[field] !== undefined && isUniqueField(error, field)) {
              const label = field === 'sku' ? 'SKU' : 'URL slug';
              const message = `${label} ${fields[field]} is already in use. Enter a different ${field === 'sku' ? 'SKU' : 'URL slug'}.`;
              throw new ConflictException({
                statusCode: 409,
                message,
                fieldErrors: { [field]: message },
              });
            }
          }
        }
        if (['P2002', 'P2003', 'P2004', 'P2034'].includes(error.code))
          throw new ConflictException(
            'Catalogue operation conflicts with existing data or constraints',
          );
        if (error.code === 'P2025')
          throw new NotFoundException('Catalogue record not found');
      }
      throw error;
    }
  }
  private async product(tx: Prisma.TransactionClient, id: string) {
    const product = await tx.product.findUnique({ where: { id } });
    if (!product) throw new NotFoundException('Product not found');
    return product;
  }
  private async activeCategory(tx: Prisma.TransactionClient, id: string) {
    const category = await tx.category.findUnique({ where: { id } });
    if (!category) throw new NotFoundException('Category not found');
    if (category.status !== 'ACTIVE')
      throw new ConflictException('Category must be active');
  }
  private async generatedSlug(tx: Prisma.TransactionClient, name: string) {
    const base =
      name
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .slice(0, 180)
        .replace(/^-+|-+$/g, '') || 'product';
    let slug = base;
    let suffix = 2;
    // Called under the catalogue mutation lock, so simultaneous creates using
    // the same name choose different slugs. The database remains authoritative.
    while (
      await tx.product.findUnique({ where: { slug }, select: { id: true } })
    )
      slug = `${base}-${suffix++}`;
    return slug;
  }
  async getProduct(id: string, actor?: AuthenticatedPrincipal) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: details(actor),
    });
    if (!product) throw new NotFoundException('Product not found');
    return product;
  }
  async listProducts(query: ListProductsDto) {
    const { page, limit, search, jewelleryGroupId, metalFamily, ...filters } =
      query;
    const where: Prisma.ProductWhereInput = {
      ...filters,
      AND: discoveryFilters({
        jewelleryGroupId,
        metalFamily,
        includeInactiveGroups: true,
      }),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { slug: { contains: search, mode: 'insensitive' } },
              {
                variants: {
                  some: { sku: { contains: search, mode: 'insensitive' } },
                },
              },
            ],
          }
        : {}),
    };
    const [items, total] = await this.prisma.$transaction(
      [
        this.prisma.product.findMany({
          where,
          include: { jewelleryGroups: true },
          skip: (page - 1) * limit,
          take: limit,
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        }),
        this.prisma.product.count({ where }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    return { items, total, page, limit };
  }
  private pricing(input: VariantDto['pricing']) {
    if (
      input.pricingMode === 'FIXED' &&
      (!input.fixedSellingPrice ||
        new Prisma.Decimal(input.fixedSellingPrice).lte(0))
    )
      throw new BadRequestException('Fixed price must be positive');
    if (
      input.pricingMode === 'DYNAMIC' &&
      input.fixedSellingPrice !== undefined
    )
      throw new BadRequestException(
        'Dynamic pricing cannot specify a fixed price',
      );
    return {
      pricingMode: input.pricingMode,
      fixedSellingPrice: input.fixedSellingPrice,
    };
  }
  private async selections(
    tx: Prisma.TransactionClient,
    productId: string,
    ids: string[],
  ) {
    const values = await tx.productOptionValue.findMany({
      where: { id: { in: ids }, productId },
    });
    if (
      values.length !== ids.length ||
      new Set(values.map((v) => v.optionId)).size !== values.length
    )
      throw new BadRequestException(
        'Select at most one value per option belonging to this product',
      );
    return values.map((v) => ({
      optionId: v.optionId,
      optionValueId: v.id,
    }));
  }

  private async saveOptionSelection(
    tx: Prisma.TransactionClient,
    productId: string,
    variantId: string,
    name: string,
    value: string | null,
  ) {
    const existing = await tx.productOption.findFirst({
      where: { productId, name: { equals: name, mode: 'insensitive' } },
    });
    if (value === null) {
      if (existing)
        await tx.variantOptionSelection.deleteMany({
          where: { variantId, optionId: existing.id },
        });
      return;
    }
    const option =
      existing ??
      (await tx.productOption.create({ data: { productId, name } }));
    const optionValue =
      (await tx.productOptionValue.findFirst({
        where: {
          optionId: option.id,
          value: { equals: value, mode: 'insensitive' },
        },
      })) ??
      (await tx.productOptionValue.create({
        data: { optionId: option.id, productId, value },
      }));
    await tx.variantOptionSelection.upsert({
      where: { variantId_optionId: { variantId, optionId: option.id } },
      create: {
        variantId,
        productId,
        optionId: option.id,
        optionValueId: optionValue.id,
      },
      update: { optionValueId: optionValue.id },
    });
  }

  private async saveCatalogueChoices(
    tx: Prisma.TransactionClient,
    productId: string,
    variantId: string,
    {
      ringSize,
      catalogueStone,
    }: Pick<VariantDto, 'ringSize' | 'catalogueStone'>,
  ) {
    if (ringSize !== undefined)
      await this.saveOptionSelection(
        tx,
        productId,
        variantId,
        ringSizeOption,
        ringSize === null ? null : String(ringSize),
      );
    if (catalogueStone === undefined) return;
    const existing = await tx.variantStone.findFirst({
      where: { variantId, isCatalogueStone: true },
    });
    if (
      catalogueStone &&
      new Prisma.Decimal(catalogueStone.totalStoneWeight).lte(0)
    )
      throw new BadRequestException('Stone weight must be positive');
    if (existing && existing.stoneType !== catalogueStone?.stoneType)
      await tx.variantStone.delete({ where: { id: existing.id } });
    if (catalogueStone) {
      if (existing?.stoneType === catalogueStone.stoneType)
        await tx.variantStone.update({
          where: { id: existing.id },
          data: { totalStoneWeight: catalogueStone.totalStoneWeight },
        });
      else
        await tx.variantStone.create({
          data: {
            variantId,
            ...catalogueStone,
            weightUnit: 'CARAT',
            isCatalogueStone: true,
          },
        });
    }
    await this.saveOptionSelection(
      tx,
      productId,
      variantId,
      birthstoneOption,
      catalogueStone?.stoneType ?? null,
    );
  }

  async createProduct(input: ProductDto, actor: AuthenticatedPrincipal) {
    authorizeCataloguePricing('create', input, actor);
    await this.validated(ProductDto, input);
    return this.mutate(
      actor,
      'product.created',
      async (tx) => {
        await this.activeCategory(tx, input.categoryId);
        const {
          initialVariant,
          makingChargeRule,
          ringSizes,
          jewelleryGroupIds = [],
          ...product
        } = input;
        await this.validateGroups(
          tx,
          jewelleryGroupIds,
          product.metalCategory,
          product.status ?? 'DRAFT',
        );
        if (
          initialVariant.isDefault === false ||
          initialVariant.isActive === false ||
          initialVariant.optionValueIds?.length
        )
          throw new BadRequestException(
            'Initial variant must be active and default with no pre-existing option selections',
          );
        if (
          initialVariant.pricing.pricingMode === 'DYNAMIC' &&
          new Prisma.Decimal(initialVariant.netMetalWeight).lte(0)
        )
          throw new BadRequestException(
            'Dynamic pricing requires a positive net metal weight',
          );
        if (
          makingChargeRule.method === 'PERCENTAGE_OF_METAL_VALUE' &&
          new Prisma.Decimal(makingChargeRule.chargeValue).gt(100)
        )
          throw new BadRequestException('Percentage cannot exceed 100');
        const inventory = this.initialInventory(
          initialVariant.initialQuantity,
          product.fulfilmentType,
          actor,
        );
        if (ringSizes && initialVariant.ringSize !== undefined)
          throw new BadRequestException(
            'Supply ring sizes once when creating a product',
          );
        const sizes = ringSizes ?? [initialVariant.ringSize];
        const variantInputs = sizes.map((ringSize, index) => ({
          sku:
            index === 0
              ? initialVariant.sku
              : `${initialVariant.sku}-${ringSize}`,
          ringSize,
        }));
        if (variantInputs.some(({ sku }) => sku.length > 100))
          throw new BadRequestException(
            'Use a shorter SKU to allow for the ring-size suffix',
          );
        const variants = variantInputs.map(({ sku }, index) => ({
          sku,
          netMetalWeight: initialVariant.netMetalWeight,
          weightUnit: initialVariant.weightUnit,
          isDefault: index === 0,
          pricing: { create: this.pricing(initialVariant.pricing) },
          ...(index === 0 && inventory
            ? { inventory: { create: inventory } }
            : {}),
        }));
        const created = await tx.product.create({
          data: {
            ...product,
            jewelleryGroups: {
              connect: jewelleryGroupIds.map((id) => ({ id })),
            },
            slug: product.slug ?? (await this.generatedSlug(tx, product.name)),
            makingChargeRule: { create: makingChargeRule },
            variants: {
              create: variants.length === 1 ? variants[0] : variants,
            },
          },
          include: details(actor),
        });
        if (
          !ringSizes &&
          initialVariant.ringSize === undefined &&
          initialVariant.catalogueStone === undefined
        )
          return created;
        for (const variant of created.variants) {
          await this.saveCatalogueChoices(tx, created.id, variant.id, {
            ringSize: variantInputs.find(({ sku }) => sku === variant.sku)
              ?.ringSize,
            catalogueStone: initialVariant.catalogueStone,
          });
        }
        return tx.product.findUniqueOrThrow({
          where: { id: created.id },
          include: details(actor),
        });
      },
      { sku: input.initialVariant.sku, slug: input.slug },
    );
  }
  async updateProduct(
    id: string,
    input: UpdateProductDto,
    actor: AuthenticatedPrincipal,
  ) {
    authorizeCataloguePricing('update', input, actor);
    await this.validated(UpdateProductDto, input);
    return this.mutate(
      actor,
      'product.updated',
      async (tx) => {
        const product = await this.product(tx, id);
        if (product.status === 'ARCHIVED')
          throw new ConflictException('Archived products cannot be edited');
        await this.activeCategory(tx, input.categoryId ?? product.categoryId);
        const { jewelleryGroupIds, ...content } = input;
        let ids = jewelleryGroupIds;
        if (
          jewelleryGroupIds !== undefined ||
          input.status !== undefined ||
          input.metalCategory !== undefined
        ) {
          ids =
            jewelleryGroupIds ??
            (
              await tx.product.findUniqueOrThrow({
                where: { id },
                select: { jewelleryGroups: { select: { id: true } } },
              })
            ).jewelleryGroups.map((group) => group.id);
          await this.validateGroups(
            tx,
            ids,
            input.metalCategory ?? product.metalCategory,
            input.status ?? product.status,
          );
        }
        if (input.status !== undefined || input.categoryId !== undefined)
          await tx.productMedia.updateMany({
            where: { productId: id, storageProvider: 'cloudinary' },
            data: { processingStatus: 'PENDING' },
          });
        return tx.product.update({
          where: { id },
          data: {
            ...content,
            ...(jewelleryGroupIds !== undefined
              ? {
                  jewelleryGroups: {
                    set: jewelleryGroupIds.map((id) => ({ id })),
                  },
                }
              : {}),
          },
          include: { jewelleryGroups: true },
        });
      },
      { slug: input.slug },
    );
  }
  archiveProduct(id: string, actor: AuthenticatedPrincipal) {
    return this.mutate(actor, 'product.archived', async (tx) => {
      await this.product(tx, id);
      await tx.productMedia.updateMany({
        where: { productId: id, storageProvider: 'cloudinary' },
        data: { processingStatus: 'PENDING' },
      });
      return tx.product.update({
        where: { id },
        data: { status: 'ARCHIVED' },
        include: { jewelleryGroups: true },
      });
    });
  }
  listCategories() {
    return this.prisma.category.findMany({
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }
  private async validateGroups(
    tx: Prisma.TransactionClient,
    ids: string[],
    metal: MetalCategory,
    status: string,
  ) {
    if (status === 'ACTIVE' && !ids.length)
      throw new ConflictException(
        'Select at least one jewellery group before publishing',
      );
    if (!ids.length) return;
    const groups = await tx.jewelleryGroup.findMany({
      where: { id: { in: ids } },
    });
    if (groups.length !== ids.length)
      throw new NotFoundException('Jewellery group not found');
    for (const group of groups) {
      if (group.status !== 'ACTIVE')
        throw new ConflictException('Jewellery groups must be active');
      if (group.metalFamily && !familyMetals(group.metalFamily).includes(metal))
        throw new ConflictException(
          `${group.name} does not match the selected metal`,
        );
    }
  }
  listJewelleryGroups() {
    return this.prisma.jewelleryGroup.findMany({
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
  }
  async saveJewelleryGroup(
    id: string | undefined,
    input: JewelleryGroupDto | UpdateJewelleryGroupDto,
    actor: AuthenticatedPrincipal,
  ) {
    await this.validated(
      id ? UpdateJewelleryGroupDto : JewelleryGroupDto,
      input,
    );
    return this.mutate(
      actor,
      id ? 'jewelleryGroup.updated' : 'jewelleryGroup.created',
      async (tx) => {
        if (id) {
          if (!(await tx.jewelleryGroup.findUnique({ where: { id } })))
            throw new NotFoundException('Jewellery group not found');
          if (
            input.status === 'INACTIVE' &&
            (await tx.product.count({
              where: {
                status: { not: 'ARCHIVED' },
                jewelleryGroups: { some: { id } },
              },
            }))
          )
            throw new ConflictException(
              'Reassign non-archived products before deactivating this jewellery group',
            );
          if (
            input.metalFamily &&
            (await tx.product.count({
              where: {
                jewelleryGroups: { some: { id } },
                metalCategory: { notIn: familyMetals(input.metalFamily) },
              },
            }))
          )
            throw new ConflictException(
              'Existing products do not match this metal restriction',
            );
          return tx.jewelleryGroup.update({ where: { id }, data: input });
        }
        return tx.jewelleryGroup.create({ data: input as JewelleryGroupDto });
      },
    );
  }
  async getCategory(id: string) {
    const value = await this.prisma.category.findUnique({ where: { id } });
    if (!value) throw new NotFoundException('Category not found');
    return value;
  }
  async saveCategory(
    id: string | undefined,
    input: CategoryDto | UpdateCategoryDto,
    actor: AuthenticatedPrincipal,
  ) {
    authorizeCataloguePricing('update', input, actor);
    await this.validated(id ? UpdateCategoryDto : CategoryDto, input);
    return this.mutate(
      actor,
      id ? 'category.updated' : 'category.created',
      async (tx) => {
        const existing = id
          ? await tx.category.findUnique({ where: { id } })
          : null;
        if (id && !existing) throw new NotFoundException('Category not found');
        let parentId =
          input.parentId === undefined ? existing?.parentId : input.parentId;
        const visited = new Set<string>(id ? [id] : []);
        while (parentId) {
          if (visited.has(parentId))
            throw new BadRequestException('Circular category hierarchy');
          visited.add(parentId);
          const parent = await tx.category.findUnique({
            where: { id: parentId },
          });
          if (!parent) throw new NotFoundException('Parent category not found');
          if (parent.status !== 'ACTIVE')
            throw new ConflictException('Parent category must be active');
          parentId = parent.parentId;
        }
        if (id && input.status === 'INACTIVE') {
          if (
            (await tx.product.count({
              where: { categoryId: id, status: { not: 'ARCHIVED' } },
            })) ||
            (await tx.category.count({
              where: { parentId: id, status: 'ACTIVE' },
            }))
          )
            throw new ConflictException(
              'Category has non-archived products or active children',
            );
        }
        if (id) return tx.category.update({ where: { id }, data: input });
        return tx.category.create({ data: input as CategoryDto });
      },
    );
  }
  async listVariants(productId: string, actor?: AuthenticatedPrincipal) {
    await this.product(this.prisma, productId);
    return this.prisma.productVariant.findMany({
      where: { productId },
      include: variantDetails(actor),
      orderBy: { id: 'asc' },
    });
  }
  async saveVariant(
    productId: string,
    id: string | undefined,
    input: VariantDto | UpdateVariantDto,
    actor: AuthenticatedPrincipal,
  ) {
    authorizeCataloguePricing(id ? 'update' : 'create', input, actor);
    await this.validated(id ? UpdateVariantDto : VariantDto, input);
    return this.mutate(
      actor,
      id ? 'variant.updated' : 'variant.created',
      async (tx) => {
        const product = await this.product(tx, productId);
        if (product.status === 'ARCHIVED')
          throw new ConflictException('Archived products cannot be edited');
        const current = id
          ? await tx.productVariant.findFirst({ where: { id, productId } })
          : null;
        if (id && !current)
          throw new NotFoundException('Variant not found for product');
        if (
          input.netMetalWeight !== undefined &&
          new Prisma.Decimal(input.netMetalWeight).lte(0)
        )
          throw new BadRequestException('Weight must be positive');
        const active = input.isActive ?? current?.isActive ?? true;
        const isDefault = input.isDefault ?? current?.isDefault ?? false;
        if (input.isActive !== undefined || input.isDefault !== undefined)
          await tx.productMedia.updateMany({
            where: { productId, storageProvider: 'cloudinary' },
            data: { processingStatus: 'PENDING' },
          });
        if (isDefault && !active)
          throw new ConflictException(
            'Select another default before deactivating this variant',
          );
        if (current?.isDefault && input.isDefault === false)
          throw new ConflictException('Set another variant as default instead');
        if (input.isDefault)
          await tx.productVariant.updateMany({
            where: { productId, isDefault: true },
            data: { isDefault: false },
          });
        const { optionValueIds, ...data } = input;
        const selections =
          optionValueIds === undefined
            ? undefined
            : await this.selections(tx, productId, optionValueIds);
        if (id) {
          if (selections)
            await tx.variantOptionSelection.deleteMany({
              where: {
                variantId: id,
                OR: [
                  {
                    optionId: {
                      in: selections.map(({ optionId }) => optionId),
                    },
                  },
                  {
                    optionValue: {
                      option: {
                        name: { notIn: catalogueOptions, mode: 'insensitive' },
                      },
                    },
                  },
                ],
              },
            });
          const variant = await tx.productVariant.update({
            where: { id },
            data: {
              sku: data.sku,
              netMetalWeight: data.netMetalWeight,
              weightUnit: data.weightUnit,
              isActive: data.isActive,
              isDefault: data.isDefault,
              optionSelections: selections ? { create: selections } : undefined,
            },
            include: variantDetails(actor),
          });
          if (
            input.ringSize === undefined &&
            input.catalogueStone === undefined
          )
            return variant;
          await this.saveCatalogueChoices(tx, productId, id, input);
          return tx.productVariant.findUniqueOrThrow({
            where: { id },
            include: variantDetails(actor),
          });
        }
        const create = input as VariantDto;
        const inventory = this.initialInventory(
          create.initialQuantity,
          product.fulfilmentType,
          actor,
        );
        const variant = await tx.productVariant.create({
          data: {
            productId,
            sku: create.sku,
            netMetalWeight: create.netMetalWeight,
            weightUnit: create.weightUnit,
            isDefault,
            isActive: active,
            pricing: { create: this.pricing(create.pricing) },
            optionSelections: { create: selections ?? [] },
            ...(inventory ? { inventory: { create: inventory } } : {}),
          },
          include: variantDetails(actor),
        });
        if (input.ringSize === undefined && input.catalogueStone === undefined)
          return variant;
        await this.saveCatalogueChoices(tx, productId, variant.id, input);
        return tx.productVariant.findUniqueOrThrow({
          where: { id: variant.id },
          include: variantDetails(actor),
        });
      },
      { sku: input.sku },
    );
  }
  async listMedia(productId: string) {
    await this.product(this.prisma, productId);
    return this.prisma.productMedia.findMany({
      where: { productId },
      orderBy: { displayOrder: 'asc' },
    });
  }
  async saveMedia(
    productId: string,
    id: string | undefined,
    input: MediaDto | UpdateMediaDto,
    actor: AuthenticatedPrincipal,
    stored?: StoredImage,
  ) {
    authorizeCataloguePricing('update', input, actor);
    await this.validated(id ? UpdateMediaDto : MediaDto, input);
    return this.mutate(
      actor,
      id ? 'media.updated' : 'media.created',
      async (tx) => {
        const product = await this.product(tx, productId);
        if (product.status === 'ARCHIVED')
          throw new ConflictException(
            'Archived products cannot receive or edit images',
          );
        if (
          !id &&
          (await tx.productMedia.findFirst({
            where: { mediaUrl: (input as MediaDto).mediaUrl },
            select: { id: true },
          }))
        )
          throw new ConflictException(
            'Image is already associated with a product',
          );
        if (
          id &&
          !(await tx.productMedia.findFirst({ where: { id, productId } }))
        )
          throw new NotFoundException('Media not found for product');
        if (input.isPrimary)
          await tx.productMedia.updateMany({
            where: { productId, isPrimary: true },
            data: { isPrimary: false },
          });
        return id
          ? tx.productMedia.update({ where: { id }, data: input })
          : tx.productMedia.create({
              data: {
                ...stored,
                mediaUrl: (input as MediaDto).mediaUrl,
                altText: input.altText!,
                displayOrder: input.displayOrder!,
                isPrimary: input.isPrimary,
                productId,
                mediaType: 'IMAGE',
              },
            });
      },
    );
  }
  removeMedia(productId: string, id: string, actor: AuthenticatedPrincipal) {
    return this.mutate(actor, 'media.removed', async (tx) => {
      await this.product(tx, productId);
      const media = await tx.productMedia.findFirst({
        where: { id, productId },
      });
      if (!media) throw new NotFoundException('Media not found for product');
      await tx.productMedia.delete({ where: { id } });
      if (media.isPrimary) {
        const next = await tx.productMedia.findFirst({
          where: { productId, mediaType: 'IMAGE' },
          orderBy: { displayOrder: 'asc' },
        });
        if (next)
          await tx.productMedia.update({
            where: { id: next.id },
            data: { isPrimary: true },
          });
      }
      return { id };
    });
  }
}
