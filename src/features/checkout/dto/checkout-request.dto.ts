import { Type } from 'class-transformer';
import {
  IsEmail,
  IsDefined,
  IsEnum,
  IsObject,
  IsString,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { FulfilmentMethod } from '../../../generated/prisma/client.js';

export class CheckoutContactDto {
  @ApiProperty({ example: 'Aarav Sharma', maxLength: 200 })
  @IsString()
  @MaxLength(200)
  recipientName!: string;

  @ApiPropertyOptional({ example: 'aarav@example.com', maxLength: 320 })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsEmail()
  @MaxLength(320)
  email?: string;

  @ApiProperty({ example: '+919876543210' })
  @IsString()
  @MaxLength(32)
  phone!: string;
}

export class CheckoutAddressDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MaxLength(200)
  addressLine1!: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsString()
  @MaxLength(200)
  addressLine2?: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsString()
  @MaxLength(200)
  landmark?: string;

  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MaxLength(120)
  locality!: string;

  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MaxLength(120)
  city!: string;

  @ApiPropertyOptional({ maxLength: 120 })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsString()
  @MaxLength(120)
  district?: string;

  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MaxLength(120)
  state!: string;

  @ApiProperty({ maxLength: 20 })
  @IsString()
  @MaxLength(20)
  postalCode!: string;

  @ApiProperty({ example: 'IN', minLength: 2, maxLength: 2 })
  @IsString()
  @MaxLength(2)
  countryCode!: string;
}

export class CheckoutRequestDto {
  @ApiProperty({ enum: FulfilmentMethod })
  @IsEnum(FulfilmentMethod)
  fulfilmentMethod!: FulfilmentMethod;

  @ApiProperty({ type: CheckoutContactDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => CheckoutContactDto)
  contact!: CheckoutContactDto;

  @ApiPropertyOptional({ type: CheckoutAddressDto })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => CheckoutAddressDto)
  deliveryAddress?: CheckoutAddressDto;
}

export class CheckoutConfirmationRequestDto extends CheckoutRequestDto {
  @ApiProperty({
    description: 'Opaque server-generated token from checkout preview',
    minLength: 43,
    maxLength: 43,
  })
  @IsString()
  @MaxLength(43)
  priceAcknowledgementToken!: string;
}
