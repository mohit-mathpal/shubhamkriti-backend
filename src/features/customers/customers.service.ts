import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  type Customer,
  type CustomerAddress,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

type CustomerTransaction = Prisma.TransactionClient;

interface CustomerIdRow {
  id: string;
}

export interface CreateCustomerInput {
  firstName: string;
  lastName: string;
  email?: string | null;
  phone?: string | null;
}

export interface UpdateCustomerInput {
  firstName?: string;
  lastName?: string;
  email?: string | null;
  phone?: string | null;
}

export interface CreateCustomerAddressInput {
  label?: string | null;
  recipientName: string;
  recipientPhone: string;
  addressLine1: string;
  addressLine2?: string | null;
  landmark?: string | null;
  locality: string;
  city: string;
  district?: string | null;
  state: string;
  postalCode: string;
  countryCode?: string;
  isDefault?: boolean;
}

export type UpdateCustomerAddressInput = Partial<
  Omit<CreateCustomerAddressInput, 'isDefault'>
>;

@Injectable()
export class CustomersService {
  constructor(private readonly prisma: PrismaService) {}

  async createCustomer(input: CreateCustomerInput): Promise<Customer> {
    return this.prisma.customer.create({
      data: {
        firstName: this.requiredText(input.firstName, 'First name', 100),
        lastName: this.requiredText(input.lastName, 'Last name', 100),
        email: this.normalizeEmail(input.email),
        phone: this.normalizePhone(input.phone, 'Customer phone'),
      },
    });
  }

  async updateCustomer(
    customerId: string,
    input: UpdateCustomerInput,
  ): Promise<Customer> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, customerId);
      const current = await tx.customer.findUniqueOrThrow({
        where: { id: customerId },
      });

      const data: Prisma.CustomerUpdateInput = {};
      if (input.firstName !== undefined) {
        data.firstName = this.requiredText(input.firstName, 'First name', 100);
      }
      if (input.lastName !== undefined) {
        data.lastName = this.requiredText(input.lastName, 'Last name', 100);
      }
      if (input.email !== undefined) {
        const email = this.normalizeEmail(input.email);
        data.email = email;
        if (email !== current.email) {
          data.emailVerifiedAt = null;
        }
      }
      if (input.phone !== undefined) {
        const phone = this.normalizePhone(input.phone, 'Customer phone');
        data.phone = phone;
        if (phone !== current.phone) {
          data.phoneVerifiedAt = null;
        }
      }

      return tx.customer.update({
        where: { id: customerId },
        data,
      });
    });
  }

  async addAddress(
    customerId: string,
    input: CreateCustomerAddressInput,
  ): Promise<CustomerAddress> {
    const data = this.prepareAddressCreate(input);

    return this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, customerId);
      if (input.isDefault === true) {
        await tx.customerAddress.updateMany({
          where: { customerId, isDefault: true },
          data: { isDefault: false },
        });
      }

      return tx.customerAddress.create({
        data: {
          ...data,
          customerId,
          isDefault: input.isDefault ?? false,
        },
      });
    });
  }

  async updateAddress(
    customerId: string,
    addressId: string,
    input: UpdateCustomerAddressInput,
  ): Promise<CustomerAddress> {
    const data = this.prepareAddressUpdate(input);

    return this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, customerId);
      const result = await tx.customerAddress.updateMany({
        where: { id: addressId, customerId, isActive: true },
        data,
      });
      if (result.count !== 1) {
        throw new NotFoundException('Customer address was not found');
      }

      return tx.customerAddress.findUniqueOrThrow({ where: { id: addressId } });
    });
  }

  async setDefaultAddress(
    customerId: string,
    addressId: string,
  ): Promise<CustomerAddress> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, customerId);
      const selected = await tx.customerAddress.findFirst({
        where: { id: addressId, customerId, isActive: true },
      });
      if (!selected) {
        throw new NotFoundException('Active customer address was not found');
      }

      await tx.customerAddress.updateMany({
        where: { customerId, isDefault: true },
        data: { isDefault: false },
      });
      return tx.customerAddress.update({
        where: { id: addressId },
        data: { isDefault: true },
      });
    });
  }

  async deactivateAddress(
    customerId: string,
    addressId: string,
  ): Promise<CustomerAddress> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, customerId);
      const result = await tx.customerAddress.updateMany({
        where: { id: addressId, customerId },
        data: { isActive: false, isDefault: false },
      });
      if (result.count !== 1) {
        throw new NotFoundException('Customer address was not found');
      }

      return tx.customerAddress.findUniqueOrThrow({ where: { id: addressId } });
    });
  }

  async listActiveAddresses(customerId: string): Promise<CustomerAddress[]> {
    return this.prisma.customerAddress.findMany({
      where: { customerId, isActive: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async clearDefaultAddress(customerId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, customerId);
      await tx.customerAddress.updateMany({
        where: { customerId, isDefault: true },
        data: { isDefault: false },
      });
    });
  }

  private async lockCustomer(
    tx: CustomerTransaction,
    customerId: string,
  ): Promise<void> {
    const rows = await tx.$queryRaw<CustomerIdRow[]>(Prisma.sql`
      SELECT "id" FROM "Customer"
       WHERE "id" = ${customerId}::uuid
       FOR UPDATE
    `);
    if (!rows[0]) {
      throw new NotFoundException('Customer was not found');
    }
  }

  private prepareAddressCreate(
    input: CreateCustomerAddressInput,
  ): Omit<
    Prisma.CustomerAddressUncheckedCreateInput,
    'customerId' | 'isDefault'
  > {
    return {
      label: this.optionalText(input.label, 'Address label', 50),
      recipientName: this.requiredText(
        input.recipientName,
        'Recipient name',
        200,
      ),
      recipientPhone: this.normalizePhone(
        input.recipientPhone,
        'Recipient phone',
      )!,
      addressLine1: this.requiredText(
        input.addressLine1,
        'Address line 1',
        200,
      ),
      addressLine2: this.optionalText(
        input.addressLine2,
        'Address line 2',
        200,
      ),
      landmark: this.optionalText(input.landmark, 'Landmark', 200),
      locality: this.requiredText(input.locality, 'Locality', 120),
      city: this.requiredText(input.city, 'City', 120),
      district: this.optionalText(input.district, 'District', 120),
      state: this.requiredText(input.state, 'State', 120),
      postalCode: this.requiredText(input.postalCode, 'Postal code', 20),
      countryCode: this.normalizeCountryCode(input.countryCode ?? 'IN'),
    };
  }

  private prepareAddressUpdate(
    input: UpdateCustomerAddressInput,
  ): Prisma.CustomerAddressUpdateManyMutationInput {
    const data: Prisma.CustomerAddressUpdateManyMutationInput = {};
    if (input.label !== undefined) {
      data.label = this.optionalText(input.label, 'Address label', 50);
    }
    if (input.recipientName !== undefined) {
      data.recipientName = this.requiredText(
        input.recipientName,
        'Recipient name',
        200,
      );
    }
    if (input.recipientPhone !== undefined) {
      data.recipientPhone = this.normalizePhone(
        input.recipientPhone,
        'Recipient phone',
      )!;
    }
    if (input.addressLine1 !== undefined) {
      data.addressLine1 = this.requiredText(
        input.addressLine1,
        'Address line 1',
        200,
      );
    }
    if (input.addressLine2 !== undefined) {
      data.addressLine2 = this.optionalText(
        input.addressLine2,
        'Address line 2',
        200,
      );
    }
    if (input.landmark !== undefined) {
      data.landmark = this.optionalText(input.landmark, 'Landmark', 200);
    }
    if (input.locality !== undefined) {
      data.locality = this.requiredText(input.locality, 'Locality', 120);
    }
    if (input.city !== undefined) {
      data.city = this.requiredText(input.city, 'City', 120);
    }
    if (input.district !== undefined) {
      data.district = this.optionalText(input.district, 'District', 120);
    }
    if (input.state !== undefined) {
      data.state = this.requiredText(input.state, 'State', 120);
    }
    if (input.postalCode !== undefined) {
      data.postalCode = this.requiredText(input.postalCode, 'Postal code', 20);
    }
    if (input.countryCode !== undefined) {
      data.countryCode = this.normalizeCountryCode(input.countryCode);
    }
    return data;
  }

  private normalizeEmail(value: string | null | undefined): string | null {
    if (value == null) {
      return null;
    }
    const email = value.trim().toLowerCase();
    if (
      email.length === 0 ||
      email.length > 320 ||
      !/^[^\s@]+@[^\s@]+$/u.test(email)
    ) {
      throw new BadRequestException('Email address is invalid');
    }
    return email;
  }

  private normalizePhone(
    value: string | null | undefined,
    field: string,
  ): string | null {
    if (value == null) {
      return null;
    }
    let phone = value.trim().replace(/[\s().-]/gu, '');
    if (phone.startsWith('00')) {
      phone = `+${phone.slice(2)}`;
    }
    if (!/^\+[1-9][0-9]{1,14}$/u.test(phone)) {
      throw new BadRequestException(
        `${field} must include a country code in E.164 format`,
      );
    }
    return phone;
  }

  private normalizeCountryCode(value: string): string {
    const countryCode = value.trim().toUpperCase();
    if (!/^[A-Z]{2}$/u.test(countryCode)) {
      throw new BadRequestException(
        'Country code must be an ISO 3166-1 alpha-2 code',
      );
    }
    return countryCode;
  }

  private requiredText(
    value: string,
    field: string,
    maxLength: number,
  ): string {
    const normalized = value.trim();
    if (normalized.length === 0 || normalized.length > maxLength) {
      throw new BadRequestException(
        `${field} must contain between 1 and ${maxLength} characters`,
      );
    }
    return normalized;
  }

  private optionalText(
    value: string | null | undefined,
    field: string,
    maxLength: number,
  ): string | null {
    if (value == null) {
      return null;
    }
    return this.requiredText(value, field, maxLength);
  }
}
