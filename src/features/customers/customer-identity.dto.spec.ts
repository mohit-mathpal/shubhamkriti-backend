import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CustomerPageDto,
  CustomerAddressInputDto,
  UpdateCustomerAddressDto,
  UpdateCustomerProfileDto,
} from './customer-identity.dto.js';

describe('customer boundary validation', () => {
  const options = { whitelist: true, forbidNonWhitelisted: true };
  it('rejects public identity, role, status and verification updates', async () => {
    for (const key of [
      'id',
      'customerId',
      'role',
      'status',
      'phoneVerifiedAt',
      'emailVerifiedAt',
      'loginEmail',
    ]) {
      const errors = await validate(
        plainToInstance(UpdateCustomerProfileDto, { [key]: 'arbitrary' }),
        options,
      );
      expect(errors.some((e) => e.property === key)).toBe(true);
    }
  });
  it('rejects null names and invalid profile contacts', async () => {
    for (const input of [
      { firstName: null },
      { firstName: '' },
      { email: 'bad' },
      { phone: '12345' },
    ])
      expect(
        (
          await validate(
            plainToInstance(UpdateCustomerProfileDto, input),
            options,
          )
        ).length,
      ).toBeGreaterThan(0);
  });
  it('requires default changes through the separate endpoint and rejects null required address fields', async () => {
    const strict = plainToInstance(
      CustomerAddressInputDto,
      {
        recipientName: 'Customer',
        recipientPhone: '+919876543210',
        addressLine1: '12 Lane',
        locality: 'Civil Lines',
        city: 'Jaipur',
        state: 'Rajasthan',
        postalCode: '302001',
        isDefault: 'false',
      },
      { enableImplicitConversion: true },
    );
    expect(
      (await validate(strict, options)).some(
        (error) => error.property === 'isDefault',
      ),
    ).toBe(true);
    expect(
      (
        await validate(
          plainToInstance(UpdateCustomerAddressDto, { isDefault: true }),
          options,
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(
      (
        await validate(
          plainToInstance(UpdateCustomerAddressDto, { city: null }),
          options,
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(
      await validate(
        plainToInstance(UpdateCustomerAddressDto, {
          label: null,
          addressLine2: null,
        }),
        options,
      ),
    ).toEqual([]);
  });
  it('transforms bounded numeric pagination and rejects oversized or fractional pages', async () => {
    expect(
      await validate(
        plainToInstance(CustomerPageDto, { page: '2', limit: '10' }),
        options,
      ),
    ).toEqual([]);
    for (const input of [{ page: 0 }, { limit: 101 }, { page: 1.5 }])
      expect(
        (await validate(plainToInstance(CustomerPageDto, input), options))
          .length,
      ).toBeGreaterThan(0);
  });
});
