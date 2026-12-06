import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { HealthService, type HealthResponse } from './health.service.js';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get()
  @ApiOperation({ summary: 'Check whether the application is running' })
  @ApiOkResponse({
    description: 'The application is running.',
    schema: {
      example: {
        status: 'ok',
        application: 'Shubhamkriti Jewels API',
        environment: 'development',
        timestamp: '2026-11-03T12:00:00.000Z',
      },
    },
  })
  getHealth(): HealthResponse {
    return this.healthService.getHealth();
  }
}
