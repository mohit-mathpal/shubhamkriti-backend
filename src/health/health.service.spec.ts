import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { APPLICATION_NAME } from '../app.constants.js';
import { NodeEnvironment } from '../config/environment.validation.js';
import { HealthService } from './health.service.js';

describe('HealthService', () => {
  let healthService: HealthService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HealthService,
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: vi.fn().mockReturnValue(NodeEnvironment.Test),
          },
        },
      ],
    }).compile();

    healthService = module.get(HealthService);
  });

  it('returns only non-sensitive application health details', () => {
    const response = healthService.getHealth();

    expect(response).toMatchObject({
      status: 'ok',
      application: APPLICATION_NAME,
      environment: NodeEnvironment.Test,
    });
    expect(new Date(response.timestamp).toISOString()).toBe(response.timestamp);
    expect(response).not.toHaveProperty('database');
    expect(response).not.toHaveProperty('config');
  });
});
