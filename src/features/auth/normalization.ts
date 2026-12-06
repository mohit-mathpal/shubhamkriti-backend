import { BadRequestException } from '@nestjs/common';

export function normalizeEmail(value: string): string {
  const email = value.trim().toLowerCase();
  if (
    email.length === 0 ||
    email.length > 320 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)
  ) {
    throw new BadRequestException('Email address is invalid');
  }
  return email;
}

export function normalizePhone(value: string): string {
  let phone = value.trim().replace(/[\s().-]/gu, '');
  if (phone.startsWith('00')) phone = `+${phone.slice(2)}`;
  if (!/^\+[1-9][0-9]{1,14}$/u.test(phone)) {
    throw new BadRequestException(
      'Phone number must include a country code in E.164 format',
    );
  }
  return phone;
}

export function normalizeName(value: string, field = 'Name'): string {
  const name = value.trim();
  if (name.length === 0 || name.length > 200) {
    throw new BadRequestException(`${field} is invalid`);
  }
  return name;
}
