import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { IsIn, ValidateIf } from 'class-validator';
import { ListProductsDto } from './catalogue.dto.js';

export class PublicProductsDto extends OmitType(ListProductsDto, [
  'status',
] as const) {
  @ValidateIf((_o, v) => v !== undefined)
  @IsIn(['newest', 'name_asc', 'name_desc'])
  @ApiPropertyOptional({
    enum: ['newest', 'name_asc', 'name_desc'],
    default: 'newest',
  })
  sort: 'newest' | 'name_asc' | 'name_desc' = 'newest';
}
