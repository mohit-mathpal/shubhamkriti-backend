import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { AdminAuthGuard, PermissionGuard } from '../auth/auth.guards.js';
import { RequirePermissions } from '../auth/auth.decorators.js';
import { PERMISSIONS } from '../auth/rbac.constants.js';
import type { UploadedImage } from '../catalogue/catalogue-media.service.js';
import {
  AtelierRequestDto,
  ATELIER_PHOTO_COUNT,
  ATELIER_PHOTO_LIMIT,
} from './atelier.dto.js';
import { AtelierService } from './atelier.service.js';

@ApiTags('Atelier')
@Controller('atelier/transformations')
export class AtelierController {
  constructor(private readonly atelier: AtelierService) {}

  @Post()
  @ApiConsumes('multipart/form-data')
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(
    FilesInterceptor('photos', ATELIER_PHOTO_COUNT, {
      limits: {
        files: ATELIER_PHOTO_COUNT,
        fileSize: ATELIER_PHOTO_LIMIT,
        fields: 1,
        fieldSize: 12_000,
      },
    }),
  )
  create(
    @Body('brief') brief: unknown,
    @UploadedFiles() photos: UploadedImage[] = [],
  ) {
    let input: unknown;
    try {
      input = typeof brief === 'string' ? JSON.parse(brief) : null;
    } catch {
      throw new BadRequestException(
        'Check your transformation details and try again.',
      );
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException(
        'Check your transformation details and try again.',
      );
    }
    const data = plainToInstance(AtelierRequestDto, input);
    if (
      validateSync(data, { whitelist: true, forbidNonWhitelisted: true }).length
    ) {
      throw new BadRequestException(
        'Check your transformation and contact details.',
      );
    }
    return this.atelier.create(data, photos);
  }
}

@ApiTags('Admin Atelier')
@ApiBearerAuth()
@Controller('admin/atelier/transformations')
@UseGuards(AdminAuthGuard, PermissionGuard)
@RequirePermissions(PERMISSIONS.CUSTOMERS_READ)
export class AtelierStaffController {
  constructor(private readonly atelier: AtelierService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Query('before') before?: string) {
    return this.atelier.list(before);
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  detail(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.atelier.detail(id);
  }

  @Get(':id/photos/:position')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async photo(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('position', ParseIntPipe) position: number,
  ) {
    const photo = await this.atelier.photo(id, position);
    return new StreamableFile(Buffer.from(photo.bytes), {
      type: photo.contentType,
    });
  }
}
