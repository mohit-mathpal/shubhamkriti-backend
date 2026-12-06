import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CategoryDto,
  MediaDto,
  ProductDto,
  ListProductsDto,
  UpdateVariantDto,
  UpdateProductDto,
  VariantDto,
} from './catalogue.dto.js';

describe('catalogue DTO validation', () => {
  it('validates initial quantity as a bounded whole number without coercing strings or booleans', async () => {
    const variant = {
      sku: 'RING',
      netMetalWeight: '1',
      weightUnit: 'GRAM',
      pricing: { pricingMode: 'FIXED', fixedSellingPrice: '100' },
    };
    for (const initialQuantity of [undefined, 0, 1, 2, 3, 2147483647])
      expect(
        await validate(
          plainToInstance(
            VariantDto,
            { ...variant, initialQuantity },
            { enableImplicitConversion: true },
          ),
        ),
      ).toHaveLength(0);
    for (const initialQuantity of [null, -1, 1.5, 2147483648, '2', true])
      expect(
        await validate(
          plainToInstance(
            VariantDto,
            { ...variant, initialQuantity },
            { enableImplicitConversion: true },
          ),
        ),
      ).not.toHaveLength(0);
  });
  it('requires complete product configuration', async () => {
    expect(
      (await validate(plainToInstance(ProductDto, {}))).length,
    ).toBeGreaterThan(5);
  });
  it('allows omitted product slugs but validates explicit slugs on creation and editing', async () => {
    const product = {
      categoryId: '10000000-0000-4000-8000-000000000001',
      name: 'Ring',
      description: '',
      metalCategory: 'SILVER',
      fulfilmentType: 'MADE_TO_ORDER',
      initialVariant: {
        sku: 'R1',
        netMetalWeight: '1',
        weightUnit: 'GRAM',
        pricing: { pricingMode: 'FIXED', fixedSellingPrice: '100' },
      },
      makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '0' },
    };
    expect(await validate(plainToInstance(ProductDto, product))).toHaveLength(
      0,
    );
    expect(
      await validate(plainToInstance(UpdateProductDto, { name: 'New name' })),
    ).toHaveLength(0);
    for (const slug of [null, '', 'invalid slug', 'a'.repeat(201)]) {
      expect(
        await validate(plainToInstance(ProductDto, { ...product, slug })),
      ).not.toHaveLength(0);
      expect(
        await validate(plainToInstance(UpdateProductDto, { slug })),
      ).not.toHaveLength(0);
    }
  });
  it.each([
    'https://evil.test/image.jpg',
    '//evil.test/image.jpg',
    '/media/../secret.png',
    '/media/image.svg',
    '/media/image.png?x=1',
  ])('rejects unsafe media path %s', async (mediaUrl) => {
    expect(
      (
        await validate(
          plainToInstance(MediaDto, {
            mediaUrl,
            altText: 'Ring',
            displayOrder: 0,
          }),
        )
      ).length,
    ).toBeGreaterThan(0);
  });
  it('accepts image metadata and rejects negative ordering', async () => {
    const input = {
      mediaUrl: '/media/rings/photo.webp',
      altText: 'Ring',
      displayOrder: 0,
    };
    expect(await validate(plainToInstance(MediaDto, input))).toHaveLength(0);
    expect(
      await validate(plainToInstance(MediaDto, { ...input, displayOrder: -1 })),
    ).not.toHaveLength(0);
  });
  it('validates slugs, pagination, explicit nulls and decimal precision', async () => {
    expect(
      await validate(
        plainToInstance(CategoryDto, { name: 'Ring', slug: 'invalid slug' }),
      ),
    ).not.toHaveLength(0);
    expect(
      await validate(plainToInstance(ListProductsDto, { page: 0, limit: 101 })),
    ).toHaveLength(2);
    expect(
      await validate(plainToInstance(UpdateVariantDto, { sku: null })),
    ).not.toHaveLength(0);
    expect(
      await validate(
        plainToInstance(UpdateVariantDto, { netMetalWeight: '1.0000001' }),
      ),
    ).not.toHaveLength(0);
  });
  it('rejects string booleans even with global implicit conversion enabled', async () => {
    const input = plainToInstance(
      UpdateVariantDto,
      { isActive: 'false' },
      { enableImplicitConversion: true },
    );
    expect(await validate(input)).not.toHaveLength(0);
  });
});
