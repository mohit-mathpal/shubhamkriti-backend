import { ApiProperty } from '@nestjs/swagger';
import {
  CustomerStatus,
  OrderStatus,
  PaymentStatus,
} from '../../generated/prisma/enums.js';

export class CustomerProfileResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() firstName!: string;
  @ApiProperty() lastName!: string;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty() emailVerified!: boolean;
  @ApiProperty() phoneVerified!: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ enum: CustomerStatus }) status!: CustomerStatus;
}
export class CustomerAddressResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, nullable: true }) label!: string | null;
  @ApiProperty() recipientName!: string;
  @ApiProperty() recipientPhone!: string;
  @ApiProperty() addressLine1!: string;
  @ApiProperty({ type: String, nullable: true }) addressLine2!: string | null;
  @ApiProperty({ type: String, nullable: true }) landmark!: string | null;
  @ApiProperty() locality!: string;
  @ApiProperty() city!: string;
  @ApiProperty({ type: String, nullable: true }) district!: string | null;
  @ApiProperty() state!: string;
  @ApiProperty() postalCode!: string;
  @ApiProperty() countryCode!: string;
  @ApiProperty() isDefault!: boolean;
}
export class CustomerDirectoryItemResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() firstName!: string;
  @ApiProperty() lastName!: string;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ enum: CustomerStatus }) status!: CustomerStatus;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() hasAccount!: boolean;
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['ACTIVE', 'INACTIVE', 'BLOCKED'],
  })
  accountStatus!: string | null;
  @ApiProperty() orderCount!: number;
}
export class CustomerDirectoryResponse {
  @ApiProperty({ type: [CustomerDirectoryItemResponse] })
  items!: CustomerDirectoryItemResponse[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
}
export class CustomerDetailResponse extends CustomerProfileResponse {
  @ApiProperty() hasAccount!: boolean;
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['ACTIVE', 'INACTIVE', 'BLOCKED'],
  })
  accountStatus!: string | null;
  @ApiProperty() orderCount!: number;
}
export class CustomerOrderListItemResponse {
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ enum: OrderStatus }) orderStatus!: OrderStatus;
  @ApiProperty({ enum: PaymentStatus }) paymentStatus!: PaymentStatus;
  @ApiProperty() currency!: string;
  @ApiProperty() total!: string;
  @ApiProperty() itemCount!: number;
}
export class CustomerOrderPageResponse {
  @ApiProperty({ type: [CustomerOrderListItemResponse] })
  items!: CustomerOrderListItemResponse[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
}
