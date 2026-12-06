import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  Prisma,
  type Customer,
  type CustomerAddress,
} from '../../generated/prisma/client.js';
import { CustomersService } from './customers.service.js';
import type {
  CustomerDirectoryDto,
  CustomerPageDto,
  UpdateCustomerProfileDto,
} from './customer-identity.dto.js';

export function profileResponse(row: Customer) {
  return {
    id: row.id,
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    phone: row.phone,
    emailVerified: row.emailVerifiedAt !== null,
    phoneVerified: row.phoneVerifiedAt !== null,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  };
}
export function addressResponse(row: CustomerAddress) {
  return {
    id: row.id,
    label: row.label,
    recipientName: row.recipientName,
    recipientPhone: row.recipientPhone,
    addressLine1: row.addressLine1,
    addressLine2: row.addressLine2,
    landmark: row.landmark,
    locality: row.locality,
    city: row.city,
    district: row.district,
    state: row.state,
    postalCode: row.postalCode,
    countryCode: row.countryCode,
    isDefault: row.isDefault,
  };
}

@Injectable()
export class CustomerIdentityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly customers: CustomersService,
  ) {}
  async profile(id: string) {
    const row = await this.prisma.customer.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Customer was not found');
    return profileResponse(row);
  }
  async update(id: string, input: UpdateCustomerProfileDto) {
    return profileResponse(await this.customers.updateCustomer(id, input));
  }
  async addresses(id: string) {
    return (await this.customers.listActiveAddresses(id)).map(addressResponse);
  }
  async address(id: string, addressId: string) {
    const row = await this.prisma.customerAddress.findFirst({
      where: { id: addressId, customerId: id, isActive: true },
    });
    if (!row) throw new NotFoundException('Customer address was not found');
    return addressResponse(row);
  }
  async directory(query: CustomerDirectoryDto) {
    const q = query.q?.trim().replace(/[\\%_]/gu, '\\$&');
    // Literal contains: Prisma parameterizes and escapes search operators.
    const where: Prisma.CustomerWhereInput = q
      ? {
          OR: [
            { email: { contains: q, mode: 'insensitive' } },
            { phone: { contains: q, mode: 'insensitive' } },
            {
              AND: q.split(/\s+/u).map((word) => ({
                OR: [
                  {
                    firstName: {
                      contains: word,
                      mode: 'insensitive' as const,
                    },
                  },
                  {
                    lastName: {
                      contains: word,
                      mode: 'insensitive' as const,
                    },
                  },
                ],
              })),
            },
          ],
        }
      : {};
    return this.prisma.$transaction(
      async (tx) => {
        const [total, rows] = await Promise.all([
          tx.customer.count({ where }),
          tx.customer.findMany({
            where,
            skip: (query.page - 1) * query.limit,
            take: query.limit,
            orderBy:
              query.sort === 'name'
                ? [
                    { firstName: query.direction },
                    { lastName: query.direction },
                    { id: query.direction },
                  ]
                : [{ createdAt: query.direction }, { id: query.direction }],
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              phone: true,
              status: true,
              createdAt: true,
              account: { select: { id: true, status: true } },
              _count: { select: { orders: true, guestOrderClaims: true } },
            },
          }),
        ]);
        return {
          items: rows.map(({ account, _count, createdAt, ...row }) => ({
            ...row,
            createdAt: createdAt.toISOString(),
            hasAccount: !!account,
            accountStatus: account?.status ?? null,
            orderCount: _count.orders + _count.guestOrderClaims,
          })),
          total,
          page: query.page,
          limit: query.limit,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  async detail(id: string) {
    const row = await this.prisma.customer.findUnique({
      where: { id },
      include: {
        account: { select: { id: true, status: true } },
        _count: { select: { orders: true, guestOrderClaims: true } },
      },
    });
    if (!row) throw new NotFoundException('Customer was not found');
    return {
      ...profileResponse(row),
      hasAccount: !!row.account,
      accountStatus: row.account?.status ?? null,
      orderCount: row._count.orders + row._count.guestOrderClaims,
    };
  }
  async orders(id: string, query: CustomerPageDto) {
    const where: Prisma.OrderWhereInput = {
      OR: [{ customerId: id }, { guestClaim: { customerId: id } }],
    };
    return this.prisma.$transaction(
      async (tx) => {
        const [total, orders] = await Promise.all([
          tx.order.count({ where }),
          tx.order.findMany({
            where,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            skip: (query.page - 1) * query.limit,
            take: query.limit,
            select: {
              id: true,
              publicId: true,
              createdAt: true,
              status: true,
              paymentStatus: true,
              total: true,
              currencyCode: true,
            },
          }),
        ]);
        const counts = orders.length
          ? await tx.orderItem.groupBy({
              by: ['orderId'],
              where: { orderId: { in: orders.map((o) => o.id) } },
              _sum: { quantity: true },
            })
          : [];
        const quantities = new Map(
          counts.map((c) => [c.orderId, c._sum.quantity ?? 0]),
        );
        return {
          items: orders.map((o) => ({
            orderId: o.publicId,
            createdAt: o.createdAt.toISOString(),
            orderStatus: o.status,
            paymentStatus: o.paymentStatus,
            total: o.total.toFixed(2),
            currency: o.currencyCode,
            itemCount: quantities.get(o.id) ?? 0,
          })),
          total,
          page: query.page,
          limit: query.limit,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
}
