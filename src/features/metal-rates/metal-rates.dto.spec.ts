import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { MetalCategory, WeightUnit } from '../../generated/prisma/enums.js';
import { CreateMetalRateDto, ListMetalRatesDto } from './metal-rates.dto.js';

const valid = {
  metalCategory: 'GOLD_22K',
  rateAmount: '7500.123456',
  basisWeight: '1',
  basisUnit: 'GRAM',
  effectiveAt: '2026-11-05T10:00:00.123+05:30',
};

function errors(input: Record<string, unknown>) {
  return validate(
    plainToInstance(CreateMetalRateDto, input, {
      enableImplicitConversion: true,
    }),
    {
      whitelist: true,
      forbidNonWhitelisted: true,
    },
  );
}

describe('metal rate DTOs', () => {
  it.each(Object.values(MetalCategory))(
    'accepts existing metal/purity category %s',
    async (metalCategory) => {
      expect(await errors({ ...valid, metalCategory })).toHaveLength(0);
    },
  );
  it.each(Object.values(WeightUnit))(
    'accepts existing basis unit %s for either metal',
    async (basisUnit) => {
      for (const metalCategory of ['GOLD_24K', 'SILVER']) {
        expect(
          await errors({ ...valid, metalCategory, basisUnit }),
        ).toHaveLength(0);
      }
    },
  );
  it('accepts exact maximum precision, smallest positive values and optional metadata', async () => {
    expect(
      await errors({
        ...valid,
        rateAmount: '9999999999999.999999',
        basisWeight: '999999999999.999999',
        note: 'Source reference',
        currencyCode: 'INR',
      }),
    ).toHaveLength(0);
    expect(
      await errors({
        ...valid,
        rateAmount: '0.000001',
        basisWeight: '0.000001',
      }),
    ).toHaveLength(0);
  });
  it.each([
    {},
    { metalCategory: 'GOLD' },
    { metalCategory: 'GOLD_14K' },
    { metalCategory: 'PLATINUM' },
    { metalCategory: null },
    { basisUnit: 'OUNCE' },
    { basisUnit: null },
    { currencyCode: 'USD' },
    { currencyCode: null },
    { purity: '925' },
    { id: '10000000-0000-4000-8000-000000000001' },
    { recordedByStaffId: '10000000-0000-4000-8000-000000000001' },
    { recordedAt: valid.effectiveAt },
    { effectiveTo: valid.effectiveAt },
    { note: null },
    { note: 123 },
    { note: 'x'.repeat(10001) },
  ])(
    'rejects missing, unsupported or server-owned fields: %j',
    async (override) => {
      const input = Object.keys(override).length
        ? { ...valid, ...override }
        : {};
      expect(await errors(input)).not.toHaveLength(0);
    },
  );
  it.each([
    '0',
    '0.000000',
    '-1',
    '-0.000001',
    '1e3',
    'NaN',
    'Infinity',
    '.1',
    '1.',
    '01',
    ' 1',
    '1 ',
    '1,000',
    '1.0000001',
    '',
    null,
    7500,
    {},
    true,
  ])('rejects invalid rate and basis decimals: %j', async (value) => {
    for (const field of ['rateAmount', 'basisWeight']) {
      expect(await errors({ ...valid, [field]: value })).not.toHaveLength(0);
    }
  });
  it('rejects decimal overflow', async () => {
    expect(
      await errors({ ...valid, rateAmount: '10000000000000' }),
    ).not.toHaveLength(0);
    expect(
      await errors({ ...valid, basisWeight: '1000000000000' }),
    ).not.toHaveLength(0);
  });
  it.each([
    'bad',
    '2026-02-30T10:00:00Z',
    '2026-11-05',
    '2026-11-05T10:00:00',
    '2026-11-05 10:00:00Z',
    '2026-11-05T10:00:00.1234Z',
    '2026-11-05T25:00:00Z',
    '2026-11-05T10:00:00+25:00',
    '0000-01-01T00:00:00Z',
    null,
    0,
  ])(
    'rejects invalid or ambiguous effective timestamp %j',
    async (effectiveAt) => {
      expect(await errors({ ...valid, effectiveAt })).not.toHaveLength(0);
    },
  );
  it('accepts bounded filters and transforms pagination', async () => {
    const query = plainToInstance(ListMetalRatesDto, {
      page: '2',
      limit: '10',
      metalCategory: 'SILVER',
      basisUnit: 'KILOGRAM',
      effectiveAtFrom: '2026-01-01T00:00:00Z',
      effectiveAtTo: '2026-01-01T05:30:00+05:30',
      recordedAtFrom: '2026-01-01T00:00:00Z',
      recordedAtTo: '2027-01-01T00:00:00Z',
    });
    expect(await validate(query)).toHaveLength(0);
    expect(query).toMatchObject({ page: 2, limit: 10 });
    expect(await validate(new ListMetalRatesDto())).toHaveLength(0);
  });
  it.each([
    { page: 0 },
    { page: 'abc' },
    { page: '1.5' },
    { page: 1000001 },
    { limit: 0 },
    { limit: 101 },
    { limit: null },
    { metalCategory: 'GOLD_14K' },
    { basisUnit: 'TONNE' },
    { effectiveAtFrom: 'invalid' },
    { recordedAtTo: '2026-02-30T00:00:00Z' },
    {
      effectiveAtFrom: '2027-01-01T00:00:00Z',
      effectiveAtTo: '2026-01-01T00:00:00Z',
    },
    {
      recordedAtFrom: '2027-01-01T00:00:00Z',
      recordedAtTo: '2026-01-01T00:00:00Z',
    },
  ])('rejects invalid filters or pagination %j', async (query) => {
    expect(
      await validate(
        plainToInstance(ListMetalRatesDto, query, {
          enableImplicitConversion: true,
        }),
      ),
    ).not.toHaveLength(0);
  });
});
