import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';
import { EnvironmentVariables } from '../../config/environment.validation.js';

export interface Argon2SecurityOptions {
  memoryCost: number;
  timeCost: number;
  parallelism: number;
}

export const ARGON2_POLICY = {
  minimumMemoryCostKiB: 8_192,
  maximumMemoryCostKiB: 1_048_576,
  minimumTimeCost: 2,
  maximumTimeCost: 10,
  minimumParallelism: 1,
  maximumParallelism: 16,
} as const;

export function assertPasswordPolicy(password: string): void {
  if (
    password.length < 12 ||
    password.length > 128 ||
    !/[a-z]/u.test(password) ||
    !/[A-Z]/u.test(password) ||
    !/[0-9]/u.test(password) ||
    !/[^A-Za-z0-9]/u.test(password)
  ) {
    throw new Error(
      'Password must be 12-128 characters and include upper, lower, numeric and special characters',
    );
  }
}

export function assertArgon2SecurityOptions(
  options: Argon2SecurityOptions,
): void {
  const { memoryCost, timeCost, parallelism } = options;
  if (
    !Number.isSafeInteger(memoryCost) ||
    memoryCost < ARGON2_POLICY.minimumMemoryCostKiB ||
    memoryCost > ARGON2_POLICY.maximumMemoryCostKiB
  ) {
    throw new Error('ARGON2_MEMORY_COST_KIB is outside the approved policy');
  }
  if (
    !Number.isSafeInteger(timeCost) ||
    timeCost < ARGON2_POLICY.minimumTimeCost ||
    timeCost > ARGON2_POLICY.maximumTimeCost
  ) {
    throw new Error('ARGON2_TIME_COST is outside the approved policy');
  }
  if (
    !Number.isSafeInteger(parallelism) ||
    parallelism < ARGON2_POLICY.minimumParallelism ||
    parallelism > ARGON2_POLICY.maximumParallelism
  ) {
    throw new Error('ARGON2_PARALLELISM is outside the approved policy');
  }
}

@Injectable()
export class PasswordService {
  private dummyHash: Promise<string> | undefined;

  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  async hash(password: string): Promise<string> {
    this.assertStrong(password);
    return this.hashSecret(password);
  }

  async hashSecret(secret: string): Promise<string> {
    const options = this.options();
    return argon2.hash(secret, {
      type: argon2.argon2id,
      ...options,
    });
  }

  async verify(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password);
    } catch {
      return false;
    }
  }

  async verifyOrDummy(
    hash: string | undefined,
    password: string,
  ): Promise<boolean> {
    if (hash) return this.verify(hash, password);
    this.dummyHash ??= argon2.hash('Dummy-password-never-used-9842!', {
      type: argon2.argon2id,
      ...this.options(),
    });
    await this.verify(await this.dummyHash, password);
    return false;
  }

  assertStrong(password: string): void {
    try {
      assertPasswordPolicy(password);
    } catch {
      throw new BadRequestException(
        'Password must be 12-128 characters and include upper, lower, numeric and special characters',
      );
    }
  }

  private options(): Argon2SecurityOptions {
    const options = {
      memoryCost: this.config.getOrThrow<number>('ARGON2_MEMORY_COST_KIB'),
      timeCost: this.config.getOrThrow<number>('ARGON2_TIME_COST'),
      parallelism: this.config.getOrThrow<number>('ARGON2_PARALLELISM'),
    };
    assertArgon2SecurityOptions(options);
    return options;
  }
}
