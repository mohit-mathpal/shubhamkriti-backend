import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsEmail,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { AuthAccountStatus } from '../../../generated/prisma/client.js';

export class AdminLoginDto {
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsString()
  @MaxLength(128)
  password!: string;
}

export class RefreshTokenDto {
  @IsString()
  @Length(43, 43)
  refreshToken!: string;
}

export class RegisterCustomerPasswordDto extends AdminLoginDto {
  @IsString() @MinLength(12) @MaxLength(128) declare password: string;
  @IsString() @Length(1, 100) firstName!: string;
  @IsString() @Length(1, 100) lastName!: string;
  @IsString() @MaxLength(30) phoneNumber!: string;
}

export class ChangePasswordDto {
  @IsString()
  @MaxLength(128)
  currentPassword!: string;

  @IsString()
  @MinLength(12)
  @MaxLength(128)
  newPassword!: string;
}

export class ForgotPasswordDto {
  @IsEmail()
  @MaxLength(320)
  email!: string;
}

export class ResetPasswordDto {
  @IsString()
  @Length(43, 43)
  token!: string;

  @IsString()
  @MinLength(12)
  @MaxLength(128)
  newPassword!: string;
}

export class RequestOtpDto {
  @IsString()
  @MaxLength(30)
  phoneNumber!: string;

  @IsIn(['LOGIN', 'REGISTER'])
  purpose!: 'LOGIN' | 'REGISTER';
}

export class VerifyOtpDto {
  @IsString()
  @MaxLength(30)
  phoneNumber!: string;

  @IsString()
  @Matches(/^[0-9]{6,10}$/u)
  otp!: string;

  @IsOptional()
  @IsIn(['LOGIN', 'REGISTER'])
  purpose?: 'LOGIN' | 'REGISTER';
}

export class RegisterCustomerDto {
  @IsString()
  @MaxLength(30)
  phoneNumber!: string;

  @IsString()
  @Length(43, 43)
  registrationGrant!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  firstName!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  lastName!: string;
}

export class CreateAdminDto {
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsString()
  @MinLength(12)
  @MaxLength(128)
  password!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsString({ each: true })
  @IsIn(['SUPER_ADMIN', 'ADMIN'], { each: true })
  roleCodes!: string[];
}

export class UpdateAdminDto {
  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  email?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name?: string;
}

export class UpdateAdminStatusDto {
  @IsEnum(AuthAccountStatus)
  status!: AuthAccountStatus;
}

export class ReplaceAdminRolesDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsString({ each: true })
  @IsIn(['SUPER_ADMIN', 'ADMIN'], { each: true })
  roleCodes!: string[];
}
