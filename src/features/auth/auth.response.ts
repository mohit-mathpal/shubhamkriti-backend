import { ApiProperty } from '@nestjs/swagger';

// Bearer credentials are the existing server-to-server wire contract. They must
// never appear in the Admin BFF/browser profile response or in examples/logs.
export class SessionResponse {
  @ApiProperty({ type: String, format: 'uuid' }) sessionId!: string;
  @ApiProperty({ type: String }) accessToken!: string;
  @ApiProperty({ type: 'integer' }) accessTokenExpiresInSeconds!: number;
  @ApiProperty({ type: String }) refreshToken!: string;
  @ApiProperty({ type: String, format: 'date-time' })
  refreshTokenExpiresAt!: string;
}
export class CustomerAuthenticatedResponse extends SessionResponse {
  @ApiProperty({ type: Boolean, enum: [true] }) authenticated!: true;
}

export class CustomerSessionProfileResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() firstName!: string;
  @ApiProperty() lastName!: string;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ enum: ['ACTIVE', 'INACTIVE', 'BLOCKED'] }) status!: string;
}
export class CustomerSessionResponse {
  @ApiProperty({ format: 'uuid' }) accountId!: string;
  @ApiProperty({ type: String, nullable: true }) loginEmail!: string | null;
  @ApiProperty({ type: String, nullable: true }) phoneNumber!: string | null;
  @ApiProperty({ enum: ['ACTIVE', 'INACTIVE', 'BLOCKED'] }) status!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastLoginAt!: string | null;
  @ApiProperty({ type: CustomerSessionProfileResponse })
  customer!: CustomerSessionProfileResponse;
}
export class CustomerRegistrationRequiredResponse {
  @ApiProperty({ type: Boolean, enum: [false] }) authenticated!: false;
  @ApiProperty({ type: Boolean, enum: [true] }) registrationRequired!: true;
}
export class CustomerRegistrationGrantResponse extends CustomerRegistrationRequiredResponse {
  @ApiProperty({
    type: String,
    description:
      'One-time registration capability returned only after successful REGISTER OTP verification',
  })
  registrationGrant!: string;
  @ApiProperty({ type: String, format: 'date-time' })
  registrationGrantExpiresAt!: string;
}
export class RecoveryAcceptedResponse {
  @ApiProperty({ type: Boolean, enum: [true] }) accepted!: true;
}
export class PasswordResetResponse {
  @ApiProperty({ type: Boolean, enum: [true] }) reset!: true;
}
export class OtpAcceptedResponse extends RecoveryAcceptedResponse {
  @ApiProperty({ type: 'integer' }) retryAfterSeconds!: number;
}
export class StaffRoleResponse {
  @ApiProperty({ type: String }) code!: string;
  @ApiProperty({ type: String }) name!: string;
}
export class StaffProfileResponse {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, format: 'email' }) email!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ enum: ['ACTIVE', 'INACTIVE', 'BLOCKED'] }) status!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastLoginAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: [StaffRoleResponse] }) roles!: StaffRoleResponse[];
  @ApiProperty({ type: [String] }) permissions!: string[];
}
export class ActiveSessionResponse {
  @ApiProperty({ type: String, format: 'uuid' }) sessionId!: string;
  @ApiProperty({ type: String, nullable: true }) deviceInfo!: string | null;
  @ApiProperty({ type: String, nullable: true }) ipAddress!: string | null;
  @ApiProperty({ type: String, nullable: true }) userAgent!: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, format: 'date-time' }) lastUsedAt!: string;
  @ApiProperty({ type: String, format: 'date-time' }) expiresAt!: string;
}
