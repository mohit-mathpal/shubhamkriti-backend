import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, MaxLength } from 'class-validator';
import { CurrentUser, RequirePermissions } from '../auth/auth.decorators.js';
import { AdminAuthGuard, PermissionGuard } from '../auth/auth.guards.js';
import type { AuthenticatedPrincipal } from '../auth/auth.types.js';
import { PERMISSIONS } from '../auth/rbac.constants.js';
import {
  MAX_IMAGE_BYTES,
  type UploadedImage,
} from './catalogue-media.service.js';
import { HomepageImagesService } from './homepage-images.service.js';

class HomepageImageResponse {
  @ApiProperty() slot!: string;
  @ApiProperty({ type: String, nullable: true }) mediaUrl!: string | null;
  @ApiProperty({ type: String, nullable: true }) altText!: string | null;
}

class AdminHomepageImageResponse extends HomepageImageResponse {
  @ApiProperty() label!: string;
  @ApiProperty() section!: string;
  @ApiProperty({ enum: ['default', 'uploaded', 'removed'] }) state!: string;
}

class UploadHomepageImageDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(500)
  altText!: string;
}

@ApiTags('Homepage images')
@Controller('storefront/homepage/images')
export class PublicHomepageImagesController {
  constructor(private readonly images: HomepageImagesService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: HomepageImageResponse, isArray: true })
  list() {
    return this.images.listPublished();
  }
}

@ApiTags('Admin online store')
@ApiBearerAuth()
@Controller('admin/online-store/homepage/images')
@UseGuards(AdminAuthGuard, PermissionGuard)
@RequirePermissions(PERMISSIONS.CATALOGUE_MEDIA_MANAGE)
export class AdminHomepageImagesController {
  constructor(private readonly images: HomepageImagesService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: AdminHomepageImageResponse, isArray: true })
  list() {
    return this.images.listForAdmin();
  }

  @Post(':slot')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'altText'],
      properties: {
        file: { type: 'string', format: 'binary' },
        altText: { type: 'string', maxLength: 500 },
      },
    },
  })
  @ApiCreatedResponse({ type: HomepageImageResponse })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: MAX_IMAGE_BYTES,
        files: 1,
        fields: 1,
        fieldSize: 2048,
        parts: 3,
      },
    }),
  )
  upload(
    @Param('slot') slot: string,
    @Body() input: UploadHomepageImageDto,
    @UploadedFile() file: UploadedImage | undefined,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.images.upload(slot, input.altText, file, actor);
  }

  @Delete(':slot')
  @ApiOkResponse({ type: HomepageImageResponse })
  remove(
    @Param('slot') slot: string,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.images.remove(slot, actor);
  }
}
