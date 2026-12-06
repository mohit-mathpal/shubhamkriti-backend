import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AdjustInventoryDto,
  ListInventoryDto,
  ListInventoryMovementsDto,
} from './inventory.dto.js';

const parse = (input: object) =>
  plainToInstance(ListInventoryDto, input, { enableImplicitConversion: true });
const errors = (input: object) =>
  validate(parse(input), { whitelist: true, forbidNonWhitelisted: true });

describe('Inventory query validation', () => {
  it('uses existing pagination defaults and trims search', async () => {
    expect(parse({ search: '  SKU  ' })).toMatchObject({
      page: 1,
      limit: 20,
      search: 'SKU',
    });
    expect(await errors({})).toHaveLength(0);
  });
  it.each(['true', 'false'])(
    'parses the explicit boolean %s without implicit truthiness',
    async (isActive) => {
      expect(parse({ isActive }).isActive).toBe(isActive === 'true');
      expect(await errors({ isActive })).toHaveLength(0);
    },
  );
  it.each([
    { page: 0 },
    { page: 1000001 },
    { page: '1.5' },
    { limit: 101 },
    { isActive: 'yes' },
    { isActive: '' },
    { isActive: ['true', 'false'] },
    { stockStatus: 'LOW_STOCK' },
    { status: 'PUBLISHED' },
    { fulfilmentType: 'NOW' },
    { search: 'a'.repeat(201) },
    { sort: 'price_asc' },
    { page: null },
    { stockStatus: null },
  ])('rejects invalid query %j', async (input) => {
    expect(await errors(input)).not.toHaveLength(0);
  });
});

describe('Staff adjustment validation', () => {
  const parseAdjustment = (input: object) =>
    plainToInstance(AdjustInventoryDto, input, {
      enableImplicitConversion: true,
    });
  const valid = { operation: 'ADD', quantity: 1, reason: 'Physical count' };
  it('trims a mandatory reason', async () => {
    const dto = parseAdjustment({ ...valid, reason: '  Opening count  ' });
    expect(dto.reason).toBe('Opening count');
    expect(await validate(dto)).toHaveLength(0);
  });
  it.each([
    { operation: 'SALE' },
    { quantity: 0 },
    { quantity: -1 },
    { quantity: 1.5 },
    { quantity: 2147483648 },
    { quantity: true },
    { quantity: '1' },
    { quantity: null },
    { reason: ' \n ' },
    { reason: 123 },
    { reason: null },
    { reason: 'x'.repeat(1001) },
    { actorStaffId: 'spoof' },
    { movementType: 'SALE' },
    { referenceType: 'ORDER' },
    { referenceId: 'spoof' },
    { quantityOnHand: 1 },
    { quantityReserved: 0 },
    { availableQuantity: 1 },
  ])('rejects invalid or privileged input %j', async (extra) => {
    expect(
      await validate(parseAdjustment({ ...valid, ...extra }), {
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    ).not.toHaveLength(0);
  });
  it('requires all adjustment fields', async () => {
    expect(await validate(parseAdjustment({}))).toHaveLength(3);
  });
  it('bounds and validates movement queries without accepting stock filters', async () => {
    const dto = plainToInstance(
      ListInventoryMovementsDto,
      { movementType: 'RESERVATION', page: '2' },
      { enableImplicitConversion: true },
    );
    expect(await validate(dto)).toHaveLength(0);
    expect(dto).toMatchObject({ page: 2, limit: 20 });
    for (const input of [
      { limit: 101 },
      { movementType: 'OTHER' },
      { stockStatus: 'IN_STOCK' },
      { movementType: null },
    ]) {
      expect(
        await validate(
          plainToInstance(ListInventoryMovementsDto, input, {
            enableImplicitConversion: true,
          }),
          { whitelist: true, forbidNonWhitelisted: true },
        ),
      ).not.toHaveLength(0);
    }
  });
});
