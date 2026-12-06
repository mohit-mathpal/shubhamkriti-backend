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
  ApiCreatedResponse,
  ApiAcceptedResponse,
  ApiExtraModels,
  getSchemaPath,
} from '@nestjs/swagger';
import {
  SessionResponse,
  CustomerAuthenticatedResponse,
  CustomerRegistrationRequiredResponse,
  CustomerRegistrationGrantResponse,
  OtpAcceptedResponse,
  ActiveSessionResponse,
  RecoveryAcceptedResponse,
  PasswordResetResponse,
  CustomerSessionResponse,
} from './auth.response.js';
import { CurrentUser, Public } from './auth.decorators.js';
import { CustomerAuthGuard } from './auth.guards.js';
import type { AuthenticatedPrincipal } from './auth.types.js';
import { requestContext } from './auth.types.js';
import { CustomerAuthService } from './customer-auth.service.js';
import {
  RefreshTokenDto,
  RegisterCustomerDto,
  RequestOtpDto,
  VerifyOtpDto,
  AdminLoginDto,
  RegisterCustomerPasswordDto,
  ForgotPasswordDto,
  ResetPasswordDto,
} from './dto/auth.dto.js';
import { SessionService } from './session.service.js';
import { CustomerPasswordService } from './customer-password.service.js';

@Controller('customer/auth')
@ApiExtraModels(
  CustomerAuthenticatedResponse,
  CustomerRegistrationRequiredResponse,
  CustomerRegistrationGrantResponse,
)
@UseGuards(CustomerAuthGuard)
export class CustomerAuthController {
  constructor(
    private readonly auth: CustomerAuthService,
    private readonly sessions: SessionService,
    private readonly passwords: CustomerPasswordService,
  ) {}

  @Public()
  @Post('register-password')
  @HttpCode(201)
  @ApiCreatedResponse({ type: CustomerAuthenticatedResponse })
  registerPassword(
    @Body() input: RegisterCustomerPasswordDto,
    @Req() request: Request,
  ) {
    return this.passwords.register(input, requestContext(request));
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiOkResponse({ type: CustomerAuthenticatedResponse })
  loginPassword(@Body() input: AdminLoginDto, @Req() request: Request) {
    return this.passwords.login(
      input.email,
      input.password,
      requestContext(request),
    );
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(202)
  @ApiAcceptedResponse({ type: RecoveryAcceptedResponse })
  forgotPassword(@Body() input: ForgotPasswordDto, @Req() request: Request) {
    return this.passwords.forgotPassword(input.email, requestContext(request));
  }

  @Public()
  @Post('reset-password')
  @HttpCode(200)
  @ApiOkResponse({ type: PasswordResetResponse })
  resetPassword(@Body() input: ResetPasswordDto, @Req() request: Request) {
    return this.passwords.resetPassword(
      input.token,
      input.newPassword,
      requestContext(request),
    );
  }

  @Public()
  @Post('request-otp')
  @ApiAcceptedResponse({ type: OtpAcceptedResponse })
  @HttpCode(202)
  requestOtp(@Body() input: RequestOtpDto, @Req() request: Request) {
    return this.auth.requestOtp(
      input.phoneNumber,
      input.purpose,
      requestContext(request),
    );
  }

  @Public()
  @Post('verify-otp')
  @ApiOkResponse({
    schema: {
      anyOf: [
        CustomerAuthenticatedResponse,
        CustomerRegistrationRequiredResponse,
        CustomerRegistrationGrantResponse,
      ].map((model) => ({ $ref: getSchemaPath(model) })),
    },
  })
  @HttpCode(200)
  verifyOtp(@Body() input: VerifyOtpDto, @Req() request: Request) {
    return this.auth.verifyOtp(
      input.phoneNumber,
      input.otp,
      input.purpose ?? 'LOGIN',
      requestContext(request),
    );
  }

  @Public()
  @Post('register')
  @ApiCreatedResponse({ type: CustomerAuthenticatedResponse })
  @HttpCode(201)
  register(@Body() input: RegisterCustomerDto, @Req() request: Request) {
    return this.auth.register(input, requestContext(request));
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
      { subjectId: principal.subjectId, subjectType: 'CUSTOMER' },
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
      { subjectId: principal.subjectId, subjectType: 'CUSTOMER' },
      requestContext(request),
    );
  }

  @Get('me')
  @ApiOkResponse({ type: CustomerSessionResponse })
  me(@CurrentUser() principal: AuthenticatedPrincipal) {
    return this.auth.me(principal.subjectId);
  }

  @Get('sessions')
  @ApiOkResponse({ type: [ActiveSessionResponse] })
  listSessions(@CurrentUser() principal: AuthenticatedPrincipal) {
    return this.sessions.list({
      subjectId: principal.subjectId,
      subjectType: 'CUSTOMER',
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
      { subjectId: principal.subjectId, subjectType: 'CUSTOMER' },
      requestContext(request),
    );
  }
}
