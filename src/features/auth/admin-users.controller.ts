import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AdminUsersService } from './admin-users.service.js';
import { CurrentUser, RequirePermissions } from './auth.decorators.js';
import { AdminAuthGuard, PermissionGuard } from './auth.guards.js';
import type { AuthenticatedPrincipal } from './auth.types.js';
import { requestContext } from './auth.types.js';
import {
  CreateAdminDto,
  ReplaceAdminRolesDto,
  UpdateAdminDto,
  UpdateAdminStatusDto,
} from './dto/auth.dto.js';
import { PERMISSIONS } from './rbac.constants.js';

@Controller('admin')
@UseGuards(AdminAuthGuard)
export class AdminUsersController {
  constructor(private readonly users: AdminUsersService) {}

  @Get('users')
  @RequirePermissions(PERMISSIONS.ADMIN_USERS_READ)
  @UseGuards(PermissionGuard)
  list() {
    return this.users.list();
  }

  @Get('users/:id')
  @RequirePermissions(PERMISSIONS.ADMIN_USERS_READ)
  @UseGuards(PermissionGuard)
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.users.get(id);
  }

  @Post('users')
  @RequirePermissions(PERMISSIONS.ADMIN_USERS_CREATE)
  @UseGuards(PermissionGuard)
  create(
    @Body() input: CreateAdminDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
    @Req() request: Request,
  ) {
    return this.users.create(input, actor, requestContext(request));
  }

  @Patch('users/:id')
  @RequirePermissions(PERMISSIONS.ADMIN_USERS_UPDATE)
  @UseGuards(PermissionGuard)
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: UpdateAdminDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
    @Req() request: Request,
  ) {
    return this.users.update(id, input, actor, requestContext(request));
  }

  @Patch('users/:id/status')
  @RequirePermissions(PERMISSIONS.ADMIN_USERS_BLOCK)
  @UseGuards(PermissionGuard)
  setStatus(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: UpdateAdminStatusDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
    @Req() request: Request,
  ) {
    return this.users.setStatus(
      id,
      input.status,
      actor,
      requestContext(request),
    );
  }

  @Put('users/:id/roles')
  @RequirePermissions(PERMISSIONS.ADMIN_ROLES_ASSIGN)
  @UseGuards(PermissionGuard)
  replaceRoles(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: ReplaceAdminRolesDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
    @Req() request: Request,
  ) {
    return this.users.replaceRoles(
      id,
      input.roleCodes,
      actor,
      requestContext(request),
    );
  }

  @Get('roles')
  @RequirePermissions(PERMISSIONS.ADMIN_ROLES_READ)
  @UseGuards(PermissionGuard)
  roles() {
    return this.users.roles();
  }

  @Get('permissions')
  @RequirePermissions(PERMISSIONS.ADMIN_ROLES_READ)
  @UseGuards(PermissionGuard)
  permissions() {
    return this.users.permissions();
  }
}
