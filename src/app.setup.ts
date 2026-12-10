import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { catalogueTiming } from './features/catalogue/catalogue-timing.js';
import {
  API_PREFIX,
  APPLICATION_NAME,
  JSON_BODY_LIMIT,
  OPENAPI_JSON_PATH,
  SWAGGER_PATH,
} from './app.constants.js';
import {
  EnvironmentVariables,
  NodeEnvironment,
  parseCorsOrigins,
} from './config/environment.validation.js';

export function configureApplication(app: NestExpressApplication): void {
  const config = app.get(ConfigService<EnvironmentVariables, true>);
  const corsOrigins = parseCorsOrigins(
    config.getOrThrow<string>('CORS_ORIGINS'),
  );

  app.setGlobalPrefix(API_PREFIX);
  if (process.env.CATALOGUE_TIMING === 'true')
    app.use(catalogueTiming(API_PREFIX));
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  app.useGlobalPipes(
    new ValidationPipe({
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
      whitelist: true,
    }),
  );
  if (corsOrigins.length > 0) {
    app.enableCors({
      credentials: true,
      origin: corsOrigins,
    });
  }

  if (
    config.getOrThrow<NodeEnvironment>('NODE_ENV') !==
    NodeEnvironment.Production
  ) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle(APPLICATION_NAME)
      .setDescription('REST API for the Shubhamkriti Jewels ecommerce platform')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const openApiDocument = SwaggerModule.createDocument(app, swaggerConfig);

    SwaggerModule.setup(SWAGGER_PATH, app, openApiDocument, {
      customSiteTitle: `${APPLICATION_NAME} documentation`,
      jsonDocumentUrl: OPENAPI_JSON_PATH,
    });
  }
}
