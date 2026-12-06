import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  Equals,
  IsEnum,
  IsInt,
  IsISO8601,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidateIf,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { MetalCategory, WeightUnit } from '../../generated/prisma/enums.js';

// Preserve JSON types even when the application's implicit conversion is enabled.
function RawString() {
  return applyDecorators(
    Transform(({ obj, key }) => (obj as Record<string, unknown>)[key]),
    IsString(),
  );
}

function PositiveDecimal(integerDigits: number) {
  return applyDecorators(
    RawString(),
    Matches(
      new RegExp(
        `^(?!0(?:\\.0{1,6})?$)(?:0|[1-9]\\d{0,${integerDigits - 1}})(?:\\.\\d{1,6})?$`,
      ),
      {
        message: 'Must be a positive decimal string within database precision',
      },
    ),
  );
}

function Timestamp() {
  return applyDecorators(
    RawString(),
    IsISO8601({ strict: true, strictSeparator: true }),
    // Match timestamptz(3) without silently discarding sub-millisecond precision.
    Matches(
      /^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/,
      {
        message:
          'Use an ISO 8601 timestamp with timezone and at most 3 fractional digits',
      },
    ),
  );
}

@ValidatorConstraint({ name: 'dateRange', async: false })
class DateRange implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    const from: unknown = (args.object as Record<string, unknown>)[
      args.constraints[0] as string
    ];
    if (value === undefined || from === undefined) return true;
    return (
      typeof value === 'string' &&
      typeof from === 'string' &&
      new Date(value).getTime() >= new Date(from).getTime()
    );
  }

  defaultMessage(): string {
    return 'Range end must be at or after range start';
  }
}

export class CreateMetalRateDto {
  @IsEnum(MetalCategory)
  @ApiProperty({ enum: MetalCategory })
  metalCategory: MetalCategory;

  @PositiveDecimal(13)
  @ApiProperty({
    type: String,
    example: '7500.000001',
    description: 'INR amount, decimal(19,6)',
  })
  rateAmount: string;

  @PositiveDecimal(12)
  @ApiProperty({
    type: String,
    example: '1',
    description: 'Rate basis weight, decimal(18,6)',
  })
  basisWeight: string;

  @IsEnum(WeightUnit)
  @ApiProperty({ enum: WeightUnit })
  basisUnit: WeightUnit;

  @ValidateIf((_o, value) => value !== undefined)
  @RawString()
  @Equals('INR')
  @ApiPropertyOptional({ enum: ['INR'], default: 'INR' })
  currencyCode?: 'INR';

  @Timestamp()
  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Inclusive effective time; timezone required',
  })
  effectiveAt: string;

  @ValidateIf((_o, value) => value !== undefined)
  @RawString()
  @MaxLength(10000)
  @ApiPropertyOptional({ maxLength: 10000 })
  note?: string;
}

export class ListMetalRatesDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000000)
  @ApiPropertyOptional({
    type: 'integer',
    default: 1,
    minimum: 1,
    maximum: 1000000,
  })
  page = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @ApiPropertyOptional({
    type: 'integer',
    default: 20,
    minimum: 1,
    maximum: 100,
  })
  limit = 20;

  @ValidateIf((_o, value) => value !== undefined)
  @IsEnum(MetalCategory)
  @ApiPropertyOptional({ enum: MetalCategory })
  metalCategory?: MetalCategory;

  @ValidateIf((_o, value) => value !== undefined)
  @IsEnum(WeightUnit)
  @ApiPropertyOptional({ enum: WeightUnit })
  basisUnit?: WeightUnit;

  @ValidateIf((_o, value) => value !== undefined)
  @Timestamp()
  @ApiPropertyOptional({ type: String, format: 'date-time' })
  effectiveAtFrom?: string;

  @ValidateIf((_o, value) => value !== undefined)
  @Timestamp()
  @Validate(DateRange, ['effectiveAtFrom'])
  @ApiPropertyOptional({ type: String, format: 'date-time' })
  effectiveAtTo?: string;

  @ValidateIf((_o, value) => value !== undefined)
  @Timestamp()
  @ApiPropertyOptional({ type: String, format: 'date-time' })
  recordedAtFrom?: string;

  @ValidateIf((_o, value) => value !== undefined)
  @Timestamp()
  @Validate(DateRange, ['recordedAtFrom'])
  @ApiPropertyOptional({ type: String, format: 'date-time' })
  recordedAtTo?: string;
}

export class MetalRateResponseDto extends OmitType(CreateMetalRateDto, [
  'currencyCode',
  'note',
] as const) {
  @ApiProperty({ type: String, format: 'uuid' })
  id: string;

  @ApiProperty({ enum: ['INR'] })
  currencyCode: string;

  @ApiProperty({ type: String, format: 'date-time' })
  recordedAt: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  recordedByStaffId: string | null;

  @ApiProperty({ type: String, nullable: true })
  note: string | null;
}

export class MetalRateHistoryResponseDto {
  @ApiProperty({ type: [MetalRateResponseDto] })
  items: MetalRateResponseDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  limit: number;
}

export class CurrentMetalRateResponseDto {
  @ApiProperty({ enum: MetalCategory })
  metalCategory: MetalCategory;

  @ApiProperty({ enum: ['AVAILABLE', 'CURRENT_METAL_RATE_UNAVAILABLE'] })
  status: 'AVAILABLE' | 'CURRENT_METAL_RATE_UNAVAILABLE';

  @ApiProperty({ type: MetalRateResponseDto, nullable: true })
  rate: MetalRateResponseDto | null;
}

export class CurrentMetalRatesResponseDto {
  @ApiProperty({ type: String, format: 'date-time' })
  asOf: string;

  @ApiProperty({ type: [CurrentMetalRateResponseDto] })
  items: CurrentMetalRateResponseDto[];
}
