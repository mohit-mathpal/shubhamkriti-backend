import {
  Prisma,
  type Category,
  type Inventory,
  type JewelleryGroup,
  type MetalRate,
  type Product,
  type ProductMakingChargeRule,
  type ProductVariant,
  type VariantPriceComponent,
  type VariantPricing,
} from '../../generated/prisma/client.js';
import { currentMetalRateQuery } from '../pricing/pricing.service.js';
import { familyMetals } from './catalogue-filters.js';
import type { PublicProductsDto } from './public-catalogue.dto.js';
import type { publicMedia } from './public-media.js';

type ListingRecord = Pick<
  Product,
  'id' | 'name' | 'slug' | 'metalCategory' | 'fulfilmentType'
> & {
  category: Pick<Category, 'id' | 'name' | 'slug'>;
  jewelleryGroups: Pick<JewelleryGroup, 'id'>[];
  media: Parameters<typeof publicMedia>[0];
  variant: Pick<ProductVariant, 'id' | 'weightUnit'> & {
    netMetalWeight: string;
  };
  inventory: Pick<Inventory, 'quantityOnHand' | 'quantityReserved'> | null;
  pricing:
    | (Pick<VariantPricing, 'pricingMode'> & {
        fixedSellingPrice: string | null;
      })
    | null;
  makingCharge:
    | (Pick<ProductMakingChargeRule, 'method'> & {
        chargeValue: string;
      })
    | null;
  components: (Pick<VariantPriceComponent, 'componentType' | 'name'> & {
    amount: string;
  })[];
  rate:
    | (Pick<MetalRate, 'id' | 'basisUnit'> & {
        rateAmount: string;
        basisWeight: string;
      })
    | null;
};

type Listing = {
  items: ListingRecord[];
  total: number;
  categories: Pick<
    Category,
    'id' | 'name' | 'slug' | 'description' | 'parentId'
  >[];
  groups: Pick<
    JewelleryGroup,
    'id' | 'name' | 'slug' | 'description' | 'displayOrder' | 'metalFamily'
  >[];
};

export function readCatalogueListing(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  query: PublicProductsDto,
) {
  const {
    categoryId,
    jewelleryGroupId,
    metalCategory,
    metalFamily,
    fulfilmentType,
    search,
    sort,
    page,
    limit,
  } = query;
  const filters = [
    Prisma.sql`p.status = 'ACTIVE' AND c.status = 'ACTIVE'`,
    Prisma.sql`EXISTS (
      SELECT 1 FROM "ProductVariant" v
      WHERE v."productId" = p.id AND v."isActive" AND v."isDefault"
    )`,
  ];
  if (categoryId)
    filters.push(Prisma.sql`p."categoryId" = ${categoryId}::uuid`);
  if (jewelleryGroupId)
    filters.push(Prisma.sql`EXISTS (
    SELECT 1 FROM "_JewelleryGroupToProduct" membership
    JOIN "JewelleryGroup" g ON g.id = membership."A"
    WHERE membership."B" = p.id AND g.id = ${jewelleryGroupId}::uuid AND g.status = 'ACTIVE'
  )`);
  if (metalCategory)
    filters.push(
      Prisma.sql`p."metalCategory" = ${metalCategory}::"MetalCategory"`,
    );
  if (metalFamily) {
    const metals = familyMetals(metalFamily).map(
      (metal) => Prisma.sql`${metal}::"MetalCategory"`,
    );
    filters.push(Prisma.sql`p."metalCategory" IN (${Prisma.join(metals)})`);
  }
  if (fulfilmentType)
    filters.push(
      Prisma.sql`p."fulfilmentType" = ${fulfilmentType}::"FulfilmentType"`,
    );
  if (search) {
    const pattern = `%${search}%`;
    filters.push(Prisma.sql`(
      p.name ILIKE ${pattern} OR p.slug ILIKE ${pattern} OR EXISTS (
        SELECT 1 FROM "ProductVariant" v
        WHERE v."productId" = p.id AND v."isActive" AND v.sku ILIKE ${pattern}
      )
    )`);
  }
  const orderBy =
    sort === 'name_asc'
      ? Prisma.sql`name ASC, id ASC`
      : sort === 'name_desc'
        ? Prisma.sql`name DESC, id ASC`
        : Prisma.sql`"createdAt" DESC, id ASC`;

  // One statement keeps publication, stock, price inputs and totals in the same
  // snapshot. The database joins detail data only for cards on the requested page.
  return db.$queryRaw<[Listing]>(Prisma.sql`
    WITH matching AS (
      SELECT p.id, p.name, p.slug, p."metalCategory", p."fulfilmentType", p."createdAt",
             jsonb_build_object('id', c.id, 'name', c.name, 'slug', c.slug) AS category
      FROM "Product" p JOIN "Category" c ON c.id = p."categoryId"
      WHERE ${Prisma.join(filters, ' AND ')}
    ), page AS (
      SELECT * FROM matching ORDER BY ${orderBy} LIMIT ${limit} OFFSET ${(page - 1) * limit}
    ), cards AS (
      SELECT p.*,
             COALESCE((
               SELECT jsonb_agg(jsonb_build_object('id', g.id) ORDER BY g.id)
               FROM "_JewelleryGroupToProduct" membership
               JOIN "JewelleryGroup" g ON g.id = membership."A"
               WHERE membership."B" = p.id AND g.status = 'ACTIVE'
             ), '[]'::jsonb) AS "jewelleryGroups",
             jsonb_build_object('id', v.id, 'netMetalWeight', v."netMetalWeight"::text, 'weightUnit', v."weightUnit") AS variant,
             CASE WHEN i.id IS NOT NULL THEN
               jsonb_build_object('quantityOnHand', i."quantityOnHand", 'quantityReserved', i."quantityReserved")
             END AS inventory,
             CASE WHEN vp.id IS NOT NULL THEN
               jsonb_build_object('pricingMode', vp."pricingMode", 'fixedSellingPrice', vp."fixedSellingPrice"::text)
             END AS pricing,
             CASE WHEN mc.id IS NOT NULL THEN
               jsonb_build_object('method', mc.method, 'chargeValue', mc."chargeValue"::text)
             END AS "makingCharge",
             CASE WHEN rate.id IS NOT NULL THEN
               jsonb_build_object('id', rate.id, 'rateAmount', rate."rateAmount"::text,
                                  'basisWeight', rate."basisWeight"::text, 'basisUnit', rate."basisUnit")
             END AS rate,
             COALESCE((
               SELECT jsonb_agg(jsonb_build_object('componentType', pc."componentType",
                                'name', pc.name, 'amount', pc.amount::text) ORDER BY pc.id)
               FROM "VariantPriceComponent" pc
               WHERE pc."variantId" = v.id AND vp."pricingMode" = 'DYNAMIC'
             ), '[]'::jsonb) AS components,
             COALESCE((
               SELECT jsonb_agg(to_jsonb(m) ORDER BY m."displayOrder", m.id)
               FROM "ProductMedia" m
               WHERE m."productId" = p.id AND m."mediaType" = 'IMAGE' AND m."processingStatus" = 'READY'
             ), '[]'::jsonb) AS media
      FROM page p
      JOIN LATERAL (
        SELECT id, "netMetalWeight", "weightUnit" FROM "ProductVariant"
        WHERE "productId" = p.id AND "isActive" AND "isDefault"
        ORDER BY id LIMIT 1
      ) v ON true
      LEFT JOIN "Inventory" i ON i."variantId" = v.id
      LEFT JOIN "VariantPricing" vp ON vp."variantId" = v.id
      LEFT JOIN "ProductMakingChargeRule" mc ON mc."productId" = p.id
      LEFT JOIN LATERAL (
        ${currentMetalRateQuery(Prisma.sql`p."metalCategory"`)}
      ) rate ON vp."pricingMode" = 'DYNAMIC' AND mc.id IS NOT NULL
    )
    SELECT (SELECT count(*)::int FROM matching) AS total,
           COALESCE((SELECT jsonb_agg(to_jsonb(cards) ORDER BY ${orderBy}) FROM cards), '[]'::jsonb) AS items,
           COALESCE((
             SELECT jsonb_agg(to_jsonb(c) ORDER BY c.name, c.id)
             FROM (SELECT id, name, slug, description, "parentId" FROM "Category" WHERE status = 'ACTIVE') c
           ), '[]'::jsonb) AS categories,
           COALESCE((
             SELECT jsonb_agg(to_jsonb(g) ORDER BY g."displayOrder", g.name, g.id)
             FROM (SELECT id, name, slug, description, "displayOrder", "metalFamily" FROM "JewelleryGroup" WHERE status = 'ACTIVE') g
           ), '[]'::jsonb) AS groups
  `);
}
