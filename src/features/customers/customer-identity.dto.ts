import {
  ApiProperty,
  ApiPropertyOptional,
  PartialType,
  OmitType,
} from '@nestjs/swagger';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type, Transform } from 'class-transformer';
import { ValidateIf } from 'class-validator';

export class CustomerPageDto {
  @ApiPropertyOptional({ default: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page = 1;
  @ApiPropertyOptional({ default: 20 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
}
export class CustomerDirectoryDto extends CustomerPageDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ enum: ['createdAt', 'name'] })
  @IsIn(['createdAt', 'name'])
  sort: 'createdAt' | 'name' = 'createdAt';
  @ApiPropertyOptional({ enum: ['asc', 'desc'] })
  @IsIn(['asc', 'desc'])
  direction: 'asc' | 'desc' = 'desc';
}
export class UpdateCustomerProfileDto {
  @ApiPropertyOptional()
  @ValidateIf((_o, value) => value !== undefined)
  @IsString()
  @Length(1, 100)
  firstName?: string;
  @ApiPropertyOptional()
  @ValidateIf((_o, value) => value !== undefined)
  @IsString()
  @Length(1, 100)
  lastName?: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  email?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Matches(/^\+[1-9][0-9]{1,14}$/u)
  phone?: string | null;
}
export class CustomerAddressInputDto {
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 50)
  label?: string | null;
  @ApiProperty() @IsString() @Length(1, 200) recipientName!: string;
  @ApiProperty()
  @IsString()
  @Matches(/^\+[1-9][0-9]{1,14}$/u)
  recipientPhone!: string;
  @ApiProperty() @IsString() @Length(1, 200) addressLine1!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  addressLine2?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  landmark?: string | null;
  @ApiProperty() @IsString() @Length(1, 120) locality!: string;
  @ApiProperty() @IsString() @Length(1, 120) city!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  district?: string | null;
  @ApiProperty() @IsString() @Length(1, 120) state!: string;
  @ApiProperty() @IsString() @Length(1, 20) postalCode!: string;
  @ApiPropertyOptional({ default: 'IN' })
  @ValidateIf((_o, value) => value !== undefined)
  @Matches(/^[A-Z]{2}$/u)
  countryCode?: string;
  @ApiPropertyOptional()
  @ValidateIf((_o, value) => value !== undefined)
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj.isDefault)
  @IsBoolean()
  isDefault?: boolean;
}
// Default changes have a separate atomic endpoint.
export class UpdateCustomerAddressDto extends PartialType(
  OmitType(CustomerAddressInputDto, ['isDefault'] as const),
  { skipNullProperties: false },
) {}
