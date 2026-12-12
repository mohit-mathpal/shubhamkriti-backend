import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsObject,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export const ATELIER_PHOTO_LIMIT = 400 * 1024;
export const ATELIER_PHOTO_COUNT = 9;
const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class AtelierPieceDto {
  @IsIn(['Ring', 'Pendant', 'Earrings', 'Bangle', 'Chain', 'Necklace', 'Other'])
  type!: string;

  @IsIn(['Unknown', '9K', '14K', '18K', '20K', '22K', '24K'])
  purity!: string;

  @IsString()
  @Matches(/^(?:|\d{1,4}(?:\.\d{1,2})?)$/)
  weight!: string;

  @IsString()
  @Transform(trim)
  @MaxLength(500)
  notes!: string;

  @IsBoolean()
  preserveStones!: boolean;

  @IsInt()
  photo!: number;

  @IsInt()
  detail!: number;
}

export class AtelierRequestDto {
  @IsUUID('4')
  id!: string;

  @IsString()
  @Transform(trim)
  @Length(1, 100)
  name!: string;

  @IsEmail()
  @Transform(trim)
  @MaxLength(254)
  email!: string;

  @IsString()
  @Transform(trim)
  @Matches(/^(?:|\+?[0-9][0-9 ()-]{5,23})$/)
  phone!: string;

  @ArrayMinSize(1)
  @ArrayMaxSize(4)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => AtelierPieceDto)
  pieces!: AtelierPieceDto[];

  @IsIn(['Ring', 'Pendant', 'Earrings', 'Bangle', 'Help me decide'])
  form!: string;

  @IsIn(['', 'Minimal', 'Sculptural', 'Heritage'])
  direction!: string;

  @IsString()
  @Transform(trim)
  @MaxLength(1000)
  notes!: string;

  @IsInt()
  reference!: number;
}
