import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APPLICATION_NAME } from '../app.constants.js';
import {
  EnvironmentVariables,
  NodeEnvironment,
} from '../config/environment.validation.js';

export interface HealthResponse {
  status: 'ok';
  application: string;
  environment: NodeEnvironment;
  timestamp: string;
}

@Injectable()
export class HealthService {
  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  getHealth(): HealthResponse {
    return {
      status: 'ok',
      application: APPLICATION_NAME,
      environment: this.config.getOrThrow<NodeEnvironment>('NODE_ENV'),
      timestamp: new Date().toISOString(),
    };
  }
}
