import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiOkResponse,
  ApiAcceptedResponse,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import {
  SessionResponse,
  RecoveryAcceptedResponse,
  PasswordResetResponse,
  StaffProfileResponse,
  ActiveSessionResponse,
} from './auth.response.js';
import { AdminAuthService } from './admin-auth.service.js';
import { CurrentUser, Public } from './auth.decorators.js';
import { AdminAuthGuard } from './auth.guards.js';
import type {
  AuthenticatedPrincipal,
  AuthenticatedRequest,
} from './auth.types.js';
import { requestContext } from './auth.types.js';
import {
  AdminLoginDto,
  ChangePasswordDto,
  ForgotPasswordDto,
  RefreshTokenDto,
  ResetPasswordDto,
} from './dto/auth.dto.js';
import { SessionService } from './session.service.js';

@Controller('admin/auth')
@UseGuards(AdminAuthGuard)
export class AdminAuthController {
  constructor(
    private readonly auth: AdminAuthService,
    private readonly sessions: SessionService,
  ) {}

  @Public()
  @Post('login')
  @ApiOkResponse({ type: SessionResponse })
  @HttpCode(200)
  login(@Body() input: AdminLoginDto, @Req() request: Request) {
    return this.auth.login(
      input.email,
      input.password,
      requestContext(request),
    );
  }

  @Public()
  @Post('refresh')
  @ApiOkResponse({ type: SessionResponse })
  @HttpCode(200)
  refresh(@Body() input: RefreshTokenDto, @Req() request: Request) {
    return this.auth.refresh(input.refreshToken, requestContext(request));
  }

  @Post('logout')
  @HttpCode(204)
  async logout(
    @CurrentUser() principal: AuthenticatedPrincipal,
    @Req() request: Request,
  ): Promise<void> {
    await this.sessions.revokeCurrent(
      principal.sessionId,
      { subjectId: principal.subjectId, subjectType: 'ADMIN' },
      requestContext(request),
    );
  }

  @Post('logout-all')
  @HttpCode(204)
  async logoutAll(
    @CurrentUser() principal: AuthenticatedPrincipal,
    @Req() request: Request,
  ): Promise<void> {
    await this.sessions.revokeAll(
      { subjectId: principal.subjectId, subjectType: 'ADMIN' },
      requestContext(request),
    );
  }

  @Post('change-password')
  @HttpCode(200)
  changePassword(
    @Body() input: ChangePasswordDto,
    @CurrentUser() principal: AuthenticatedPrincipal,
    @Req() request: Request,
  ) {
    return this.auth.changePassword(
      principal,
      input.currentPassword,
      input.newPassword,
      requestContext(request),
    );
  }

  @Public()
  @Post('forgot-password')
  @ApiAcceptedResponse({ type: RecoveryAcceptedResponse })
  @ApiTooManyRequestsResponse({
    description: 'Recovery request limit exceeded',
  })
  @HttpCode(202)
  forgotPassword(@Body() input: ForgotPasswordDto, @Req() request: Request) {
    return this.auth.forgotPassword(input.email, requestContext(request));
  }

  @Public()
  @Post('reset-password')
  @ApiOkResponse({ type: PasswordResetResponse })
  @ApiTooManyRequestsResponse({
    description: 'Recovery confirmation limit exceeded',
  })
  @HttpCode(200)
  resetPassword(@Body() input: ResetPasswordDto, @Req() request: Request) {
    return this.auth.resetPassword(
      input.token,
      input.newPassword,
      requestContext(request),
    );
  }

  @Get('me')
  @ApiOkResponse({ type: StaffProfileResponse })
  me(
    @CurrentUser() principal: AuthenticatedPrincipal,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.auth.me(principal, request.adminProfile);
  }

  @Get('sessions')
  @ApiOkResponse({ type: [ActiveSessionResponse] })
  listSessions(@CurrentUser() principal: AuthenticatedPrincipal) {
    return this.sessions.list({
      subjectId: principal.subjectId,
      subjectType: 'ADMIN',
    });
  }

  @Delete('sessions/:sessionId')
  @HttpCode(204)
  async revokeSession(
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @CurrentUser() principal: AuthenticatedPrincipal,
    @Req() request: Request,
  ): Promise<void> {
    await this.sessions.revokeByIdentifier(
      sessionId,
      { subjectId: principal.subjectId, subjectType: 'ADMIN' },
      requestContext(request),
    );
  }
}
