import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
export class InitiatePaymentDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() idempotencyKey!: string;
}
export class VerifyPaymentDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() attemptId!: string;
  @ApiProperty()
  @Matches(/^order_[A-Za-z0-9]{1,80}$/)
  razorpay_order_id!: string;
  @ApiProperty()
  @Matches(/^pay_[A-Za-z0-9]{1,80}$/)
  razorpay_payment_id!: string;
  @ApiProperty({ writeOnly: true })
  @Matches(/^[a-f0-9]{64}$/)
  razorpay_signature!: string;
}
export class EmptyPaymentDto {}
export class RefundDto extends InitiatePaymentDto {
  @ApiProperty({
    minimum: 1,
    description:
      'Integer paise; no client payment amounts are accepted elsewhere',
  })
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj.amountPaise)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  amountPaise!: number;
  @ApiProperty()
  @IsString()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}
export class ResolvePaymentDto {
  @ApiProperty()
  @IsString()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}
export class PaymentQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page = 1;
  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsIn([
    'CREATED',
    'PENDING',
    'AUTHORIZED',
    'CAPTURED',
    'FAILED',
    'CANCELLED',
    'EXPIRED',
    'VERIFICATION_REQUIRED',
  ])
  status?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsIn(['REQUESTED', 'PENDING', 'PROCESSED', 'FAILED', 'REJECTED'])
  refundStatus?: string;
}
