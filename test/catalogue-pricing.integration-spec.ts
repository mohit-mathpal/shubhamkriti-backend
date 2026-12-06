import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';

const migrationUrl = new URL(
  '../prisma/migrations/20261103000000_catalogue_pricing/migration.sql',
  import.meta.url,
);

let adminClient: Client;
let databaseClient: Client;
let disposableDatabaseName: string;
let categoryId: string;

function getLocalAdminUrl(): URL {
  const value = process.env.TEST_POSTGRES_ADMIN_URL;
  if (!value) {
    throw new Error(
      'TEST_POSTGRES_ADMIN_URL is required and must point to a local disposable PostgreSQL server',
    );
  }

  const url = new URL(value);
  const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
  if (
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !loopbackHosts.has(url.hostname)
  ) {
    throw new Error(
      'Integration tests refuse non-loopback PostgreSQL hosts; Neon and other persistent databases are forbidden',
    );
  }

  return url;
}

function quoteIdentifier(identifier: string): string {
  if (!/^[a-z0-9_]+$/.test(identifier)) {
    throw new Error(`Unsafe generated database identifier: ${identifier}`);
  }

  return `"${identifier}"`;
}

async function inTransaction<T>(work: () => Promise<T>): Promise<T> {
  await databaseClient.query('BEGIN');
  try {
    const result = await work();
    await databaseClient.query('COMMIT');
    return result;
  } catch (error) {
    await databaseClient.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

interface CompleteProductOptions {
  variantCount?: number;
  netMetalWeight?: number;
  fixedSellingPrice?: number;
  pricingCurrency?: string;
  makingMethod?: 'FIXED_PER_PIECE' | 'PER_GRAM' | 'PERCENTAGE_OF_METAL_VALUE';
  makingValue?: number;
  makingCurrency?: string;
}

interface CreatedProduct {
  productId: string;
  variantIds: string[];
}

async function createCompleteProduct(
  options: CompleteProductOptions = {},
): Promise<CreatedProduct> {
  const productId = randomUUID();
  const variantIds = Array.from({ length: options.variantCount ?? 1 }, () =>
    randomUUID(),
  );
  const slug = `product-${productId}`;

  return inTransaction(async () => {
    await databaseClient.query(
      `INSERT INTO "Product" (
        "id", "categoryId", "name", "slug", "description", "metalCategory",
        "fulfilmentType", "status", "createdAt", "updatedAt"
      ) VALUES ($1, $2, 'Integration product', $3, 'Test product',
        'GOLD_18K', 'READY_TO_SHIP', 'DRAFT', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [productId, categoryId, slug],
    );

    for (const [index, variantId] of variantIds.entries()) {
      await databaseClient.query(
        `INSERT INTO "ProductVariant" (
          "id", "productId", "sku", "netMetalWeight", "weightUnit",
          "isDefault", "isActive", "createdAt", "updatedAt"
        ) VALUES ($1, $2, $3, $4, 'GRAM', $5, true,
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [
          variantId,
          productId,
          `SKU-${variantId}`,
          options.netMetalWeight ?? 1,
          index === 0,
        ],
      );
      await databaseClient.query(
        `INSERT INTO "VariantPricing" (
          "id", "variantId", "pricingMode", "currencyCode", "fixedSellingPrice",
          "createdAt", "updatedAt"
        ) VALUES ($1, $2, 'FIXED', $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [
          randomUUID(),
          variantId,
          options.pricingCurrency ?? 'INR',
          options.fixedSellingPrice ?? 100,
        ],
      );
    }

    await databaseClient.query(
      `INSERT INTO "ProductMakingChargeRule" (
        "id", "productId", "method", "chargeValue", "currencyCode",
        "createdAt", "updatedAt"
      ) VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [
        randomUUID(),
        productId,
        options.makingMethod ?? 'FIXED_PER_PIECE',
        options.makingValue ?? 0,
        options.makingCurrency ?? 'INR',
      ],
    );

    return { productId, variantIds };
  });
}

async function createOption(
  productId: string,
  name: string,
  values: string[],
): Promise<{ optionId: string; valueIds: string[] }> {
  const optionId = randomUUID();
  await databaseClient.query(
    `INSERT INTO "ProductOption" ("id", "productId", "name")
     VALUES ($1, $2, $3)`,
    [optionId, productId, name],
  );

  const valueIds: string[] = [];
  for (const value of values) {
    const valueId = randomUUID();
    valueIds.push(valueId);
    await databaseClient.query(
      `INSERT INTO "ProductOptionValue" (
        "id", "optionId", "productId", "value"
      ) VALUES ($1, $2, $3, $4)`,
      [valueId, optionId, productId, value],
    );
  }

  return { optionId, valueIds };
}

async function selectOptionValue(
  variantId: string,
  productId: string,
  optionId: string,
  optionValueId: string,
): Promise<void> {
  await databaseClient.query(
    `INSERT INTO "VariantOptionSelection" (
      "id", "variantId", "productId", "optionId", "optionValueId"
    ) VALUES ($1, $2, $3, $4, $5)`,
    [randomUUID(), variantId, productId, optionId, optionValueId],
  );
}

beforeAll(async () => {
  const adminUrl = getLocalAdminUrl();
  disposableDatabaseName = `shubhamkriti_catalogue_test_${randomUUID().replaceAll('-', '')}`;
  adminClient = new Client({ connectionString: adminUrl.toString() });
  await adminClient.connect();
  await adminClient.query(
    `CREATE DATABASE ${quoteIdentifier(disposableDatabaseName)}`,
  );

  const databaseUrl = new URL(adminUrl);
  databaseUrl.pathname = `/${disposableDatabaseName}`;
  databaseClient = new Client({ connectionString: databaseUrl.toString() });
  await databaseClient.connect();

  const migrationSql = await readFile(migrationUrl, 'utf8');
  await databaseClient.query(migrationSql);

  categoryId = randomUUID();
  await databaseClient.query(
    `INSERT INTO "Category" (
      "id", "name", "slug", "status", "createdAt", "updatedAt"
    ) VALUES ($1, 'Integration category', $2, 'ACTIVE',
      CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    [categoryId, `category-${categoryId}`],
  );
});

afterAll(async () => {
  await databaseClient?.end().catch(() => undefined);
  if (adminClient && disposableDatabaseName) {
    try {
      await adminClient.query(
        `DROP DATABASE ${quoteIdentifier(disposableDatabaseName)} WITH (FORCE)`,
      );
    } finally {
      await adminClient.end();
    }
  }
});

describe('catalogue and pricing PostgreSQL integrity', () => {
  it('creates a valid product with two priced variants', async () => {
    const created = await createCompleteProduct({ variantCount: 2 });

    const result = await databaseClient.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM "ProductVariant" WHERE "productId" = $1`,
      [created.productId],
    );
    expect(result.rows[0]?.count).toBe('2');
  });

  it('rejects a variant option value belonging to another product', async () => {
    const first = await createCompleteProduct();
    const second = await createCompleteProduct();
    const option = await createOption(second.productId, 'Size', ['Small']);

    await expect(
      selectOptionValue(
        first.variantIds[0]!,
        first.productId,
        option.optionId,
        option.valueIds[0]!,
      ),
    ).rejects.toThrow(/foreign key constraint/i);
  });

  it('rejects an option value belonging to a different option on the same product', async () => {
    const created = await createCompleteProduct();
    const size = await createOption(created.productId, 'Size', ['Small']);
    const finish = await createOption(created.productId, 'Finish', [
      'Polished',
    ]);

    await expect(
      selectOptionValue(
        created.variantIds[0]!,
        created.productId,
        size.optionId,
        finish.valueIds[0]!,
      ),
    ).rejects.toThrow(/foreign key constraint/i);
  });

  it('rejects two selected values for the same variant option', async () => {
    const created = await createCompleteProduct();
    const option = await createOption(created.productId, 'Size', [
      'Small',
      'Large',
    ]);
    await selectOptionValue(
      created.variantIds[0]!,
      created.productId,
      option.optionId,
      option.valueIds[0]!,
    );

    await expect(
      selectOptionValue(
        created.variantIds[0]!,
        created.productId,
        option.optionId,
        option.valueIds[1]!,
      ),
    ).rejects.toThrow(/VariantOptionSelection_variantId_optionId_key/i);
  });

  it('trims option text and rejects case-insensitive duplicates', async () => {
    const created = await createCompleteProduct();
    const option = await createOption(created.productId, '  Size  ', [
      '  Small  ',
    ]);
    const stored = await databaseClient.query<{ name: string; value: string }>(
      `SELECT o."name", v."value"
       FROM "ProductOption" o
       JOIN "ProductOptionValue" v ON v."optionId" = o."id"
       WHERE o."id" = $1`,
      [option.optionId],
    );
    expect(stored.rows[0]).toEqual({ name: 'Size', value: 'Small' });

    await expect(createOption(created.productId, 'size', [])).rejects.toThrow(
      /ProductOption_productId_name_ci_key/i,
    );
    await expect(
      databaseClient.query(
        `INSERT INTO "ProductOptionValue" (
          "id", "optionId", "productId", "value"
        ) VALUES ($1, $2, $3, ' small ')`,
        [randomUUID(), option.optionId, created.productId],
      ),
    ).rejects.toThrow(/ProductOptionValue_optionId_value_ci_key/i);
  });

  it('records archiving and rejects physical product deletion', async () => {
    const created = await createCompleteProduct();
    await databaseClient.query(
      `UPDATE "Product" SET "status" = 'ARCHIVED' WHERE "id" = $1`,
      [created.productId],
    );

    const history = await databaseClient.query<{ newStatus: string }>(
      `SELECT "newStatus" FROM "ProductStatusHistory" WHERE "productId" = $1`,
      [created.productId],
    );
    expect(history.rows).toEqual([{ newStatus: 'ARCHIVED' }]);
    await expect(
      databaseClient.query(`DELETE FROM "Product" WHERE "id" = $1`, [
        created.productId,
      ]),
    ).rejects.toThrow(/must be archived/i);
  });

  it.each([
    'Product',
    'ProductVariant',
    'ProductMakingChargeRule',
    'VariantPricing',
    'ProductStatusHistory',
    'MetalRate',
  ])('rejects TRUNCATE on protected table %s', async (table) => {
    await expect(
      databaseClient.query(`TRUNCATE TABLE "${table}" CASCADE`),
    ).rejects.toThrow(/TRUNCATE is forbidden on protected table/i);
  });

  it('rejects MetalRate UPDATE, DELETE, and TRUNCATE', async () => {
    const rateId = randomUUID();
    await databaseClient.query(
      `INSERT INTO "MetalRate" (
        "id", "metalCategory", "rateAmount", "currencyCode", "basisWeight",
        "basisUnit", "effectiveAt", "recordedAt"
      ) VALUES ($1, 'GOLD_18K', 6500, 'INR', 1, 'GRAM',
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [rateId],
    );

    await expect(
      databaseClient.query(
        `UPDATE "MetalRate" SET "rateAmount" = 6600 WHERE "id" = $1`,
        [rateId],
      ),
    ).rejects.toThrow(/immutable/i);
    await expect(
      databaseClient.query(`DELETE FROM "MetalRate" WHERE "id" = $1`, [rateId]),
    ).rejects.toThrow(/immutable/i);
    await expect(
      databaseClient.query('TRUNCATE TABLE "MetalRate"'),
    ).rejects.toThrow(/TRUNCATE is forbidden/i);
  });

  it('enforces positive weights, rates, and fixed selling prices', async () => {
    for (const netMetalWeight of [0, -1]) {
      await expect(createCompleteProduct({ netMetalWeight })).rejects.toThrow(
        /ProductVariant_weight_positive_chk/i,
      );
    }
    for (const fixedSellingPrice of [0, -1]) {
      await expect(
        createCompleteProduct({ fixedSellingPrice }),
      ).rejects.toThrow(/VariantPricing_mode_price_chk/i);
    }
    for (const rate of [0, -1]) {
      await expect(
        databaseClient.query(
          `INSERT INTO "MetalRate" (
            "id", "metalCategory", "rateAmount", "currencyCode", "basisWeight",
            "basisUnit", "effectiveAt", "recordedAt"
          ) VALUES ($1, 'SILVER', $2, 'INR', 1, 'GRAM', $3, CURRENT_TIMESTAMP)`,
          [randomUUID(), rate, new Date(Date.now() + rate).toISOString()],
        ),
      ).rejects.toThrow(/MetalRate_rate_positive_chk/i);
    }
  });

  it('allows zero making charges and components but rejects negative values', async () => {
    const created = await createCompleteProduct({ makingValue: 0 });
    await databaseClient.query(
      `INSERT INTO "VariantPriceComponent" (
        "id", "variantId", "componentType", "name", "amount", "currencyCode",
        "createdAt", "updatedAt"
      ) VALUES ($1, $2, 'LABOUR', 'Included', 0, 'INR',
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [randomUUID(), created.variantIds[0]],
    );
    await expect(
      databaseClient.query(
        `INSERT INTO "VariantPriceComponent" (
          "id", "variantId", "componentType", "name", "amount", "currencyCode",
          "createdAt", "updatedAt"
        ) VALUES ($1, $2, 'OTHER', 'Invalid', -1, 'INR',
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [randomUUID(), created.variantIds[0]],
      ),
    ).rejects.toThrow(/PriceComponent_amount_nonnegative_chk/i);
    await expect(createCompleteProduct({ makingValue: -1 })).rejects.toThrow(
      /MakingCharge_value_nonnegative_chk/i,
    );
  });

  it('accepts percentage boundaries 0 and 100 and rejects values outside them', async () => {
    await expect(
      createCompleteProduct({
        makingMethod: 'PERCENTAGE_OF_METAL_VALUE',
        makingValue: 0,
      }),
    ).resolves.toBeDefined();
    await expect(
      createCompleteProduct({
        makingMethod: 'PERCENTAGE_OF_METAL_VALUE',
        makingValue: 100,
      }),
    ).resolves.toBeDefined();
    await expect(
      createCompleteProduct({
        makingMethod: 'PERCENTAGE_OF_METAL_VALUE',
        makingValue: 100.01,
      }),
    ).rejects.toThrow(/MakingCharge_percentage_range_chk/i);
    await expect(
      createCompleteProduct({
        makingMethod: 'PERCENTAGE_OF_METAL_VALUE',
        makingValue: -0.01,
      }),
    ).rejects.toThrow(
      /MakingCharge_(?:value_nonnegative|percentage_range)_chk/i,
    );
  });

  it('rejects non-INR pricing, making charges, components, and metal rates', async () => {
    await expect(
      createCompleteProduct({ pricingCurrency: 'USD' }),
    ).rejects.toThrow(/VariantPricing_currency_inr_chk/i);
    await expect(
      createCompleteProduct({ makingCurrency: 'USD' }),
    ).rejects.toThrow(/MakingCharge_currency_inr_chk/i);

    const created = await createCompleteProduct();
    await expect(
      databaseClient.query(
        `INSERT INTO "VariantPriceComponent" (
          "id", "variantId", "componentType", "name", "amount", "currencyCode",
          "createdAt", "updatedAt"
        ) VALUES ($1, $2, 'STONE', 'Stone', 10, 'USD',
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [randomUUID(), created.variantIds[0]],
      ),
    ).rejects.toThrow(/PriceComponent_currency_inr_chk/i);
    await expect(
      databaseClient.query(
        `INSERT INTO "MetalRate" (
          "id", "metalCategory", "rateAmount", "currencyCode", "basisWeight",
          "basisUnit", "effectiveAt", "recordedAt"
        ) VALUES ($1, 'GOLD_22K', 7000, 'USD', 1, 'GRAM',
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [randomUUID()],
      ),
    ).rejects.toThrow(/MetalRate_currency_inr_chk/i);
  });

  it('switches the default variant by clearing then setting inside one transaction', async () => {
    const created = await createCompleteProduct({ variantCount: 2 });
    await inTransaction(async () => {
      await databaseClient.query(
        `UPDATE "ProductVariant" SET "isDefault" = false WHERE "id" = $1`,
        [created.variantIds[0]],
      );
      await databaseClient.query(
        `UPDATE "ProductVariant" SET "isDefault" = true WHERE "id" = $1`,
        [created.variantIds[1]],
      );
    });

    const defaults = await databaseClient.query<{ id: string }>(
      `SELECT "id" FROM "ProductVariant"
       WHERE "productId" = $1 AND "isDefault" = true`,
      [created.productId],
    );
    expect(defaults.rows).toEqual([{ id: created.variantIds[1] }]);
  });

  it('commits complete product creation in one transaction', async () => {
    const created = await createCompleteProduct();
    const result = await databaseClient.query<{ id: string }>(
      `SELECT "id" FROM "Product" WHERE "id" = $1`,
      [created.productId],
    );
    expect(result.rows).toEqual([{ id: created.productId }]);
  });

  it('rejects incomplete product creation at transaction commit', async () => {
    const productId = randomUUID();
    await expect(
      inTransaction(async () => {
        await databaseClient.query(
          `INSERT INTO "Product" (
            "id", "categoryId", "name", "slug", "description", "metalCategory",
            "fulfilmentType", "status", "createdAt", "updatedAt"
          ) VALUES ($1, $2, 'Incomplete', $3, 'Incomplete product',
            'GOLD_18K', 'MADE_TO_ORDER', 'DRAFT',
            CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
          [productId, categoryId, `incomplete-${productId}`],
        );
      }),
    ).rejects.toThrow(/must have exactly one default variant/i);

    const result = await databaseClient.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "Product" WHERE "id" = $1`,
      [productId],
    );
    expect(result.rows[0]?.count).toBe('0');
  });
});
