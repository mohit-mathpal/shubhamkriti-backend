import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { CurrentUser, RequirePermissions } from '../auth/auth.decorators.js';
import { AdminAuthGuard, PermissionGuard } from '../auth/auth.guards.js';
import {
  requestContext,
  type AuthenticatedPrincipal,
} from '../auth/auth.types.js';
import { PERMISSIONS } from '../auth/rbac.constants.js';
import {
  CreateMetalRateDto,
  ListMetalRatesDto,
  MetalRateResponseDto,
  MetalRateHistoryResponseDto,
  CurrentMetalRatesResponseDto,
} from './metal-rates.dto.js';
import { MetalRatesService } from './metal-rates.service.js';

@ApiTags('Admin metal rates')
@ApiBearerAuth()
@ApiBadRequestResponse({
  description: 'Invalid fields, dates, filters or UUID',
})
@ApiUnauthorizedResponse({ description: 'Admin authentication required' })
@ApiForbiddenResponse({ description: 'Required permission is missing' })
@Controller('admin/metal-rates')
@UseGuards(AdminAuthGuard, PermissionGuard)
export class MetalRatesController {
  constructor(private readonly rates: MetalRatesService) {}

  @Post()
  @RequirePermissions(PERMISSIONS.PRICING_METAL_RATES_MANAGE)
  @ApiOperation({ summary: 'Create an immutable effective-dated metal rate' })
  @ApiCreatedResponse({ type: MetalRateResponseDto })
  @ApiConflictResponse({
    description:
      'Category/currency/effective timestamp already exists, regardless of basis',
  })
  create(
    @Body() input: CreateMetalRateDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
    @Req() request: Request,
  ) {
    return this.rates.create(input, actor, requestContext(request));
  }

  @Get()
  @RequirePermissions(PERMISSIONS.PRICING_READ)
  @ApiOperation({
    summary: 'List historical and future rates; date ranges are inclusive',
  })
  @ApiOkResponse({ type: MetalRateHistoryResponseDto })
  list(@Query() query: ListMetalRatesDto) {
    return this.rates.list(query);
  }

  @Get('current')
  @RequirePermissions(PERMISSIONS.PRICING_READ)
  @ApiOperation({
    summary:
      'Current rates at PostgreSQL transaction time; missing categories have a null rate and explicit status',
  })
  @ApiOkResponse({ type: CurrentMetalRatesResponseDto })
  current() {
    return this.rates.current();
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.PRICING_READ)
  @ApiOperation({
    summary: 'Inspect an immutable metal rate and its effective timestamp',
  })
  @ApiNotFoundResponse({ description: 'Metal rate not found' })
  @ApiOkResponse({ type: MetalRateResponseDto })
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.rates.get(id);
  }
}
