import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsISO8601,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { OrderStatus } from '../../generated/prisma/enums.js';

export class ListOrdersDto {
  @ApiPropertyOptional({
    type: 'integer',
    default: 1,
    minimum: 1,
    maximum: 2147483647,
  })
  @IsInt()
  @Min(1)
  @Max(2147483647)
  @Type(() => Number)
  page: number = 1;

  @ApiPropertyOptional({
    type: 'integer',
    default: 20,
    minimum: 1,
    maximum: 100,
  })
  @IsInt()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  limit: number = 20;

  @ApiPropertyOptional({ enum: OrderStatus })
  @ValidateIf((_object, value) => value !== undefined)
  @IsEnum(OrderStatus)
  orderStatus?: OrderStatus;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Exact public order reference',
  })
  @ValidateIf((_object, value) => value !== undefined)
  @IsUUID()
  orderId?: string;

  @ApiPropertyOptional({
    format: 'date-time',
    description:
      'Inclusive creation time; explicit UTC or timezone offset required',
  })
  @ValidateIf((_object, value) => value !== undefined)
  @IsISO8601({ strict: true })
  @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/u)
  createdFrom?: string;

  @ApiPropertyOptional({
    format: 'date-time',
    description:
      'Exclusive creation time; explicit UTC or timezone offset required',
  })
  @ValidateIf((_object, value) => value !== undefined)
  @IsISO8601({ strict: true })
  @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/u)
  createdTo?: string;
}
