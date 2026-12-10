import {
  Module,
  type NestModule,
  type MiddlewareConsumer,
} from '@nestjs/common';
import { MediaDeadlineMiddleware } from './media-deadline.middleware.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuditService } from '../auth/audit.service.js';
import { CatalogueController } from './catalogue.controller.js';
import { CatalogueService } from './catalogue.service.js';
import { CataloguePricingGuard } from './catalogue-pricing.guard.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { CatalogueMediaService } from './catalogue-media.service.js';
import { ImageStorage, LocalImageStorage } from './image-storage.service.js';
import {
  CloudinaryImageStorage,
  ConfiguredImageStorage,
} from './cloudinary-image-storage.service.js';
import { MediaLifecycleService } from './media-lifecycle.service.js';
import { HomepageImagesService } from './homepage-images.service.js';
import {
  AdminHomepageImagesController,
  PublicHomepageImagesController,
} from './homepage-images.controller.js';
import { PublicCatalogueService } from './public-catalogue.service.js';
import {
  PublicCatalogueController,
  CatalogueImageController,
} from './public-catalogue.controller.js';

@Module({
  imports: [PrismaModule, AuthModule, PricingModule],
  controllers: [
    CatalogueController,
    PublicCatalogueController,
    CatalogueImageController,
    AdminHomepageImagesController,
    PublicHomepageImagesController,
  ],
  exports: [ImageStorage, CloudinaryImageStorage],
  providers: [
    CatalogueService,
    CataloguePricingGuard,
    AuditService,
    CatalogueMediaService,
    PublicCatalogueService,
    LocalImageStorage,
    CloudinaryImageStorage,
    MediaLifecycleService,
    HomepageImagesService,
    { provide: ImageStorage, useClass: ConfiguredImageStorage },
  ],
})
export class CatalogueModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(MediaDeadlineMiddleware)
      .forRoutes(CatalogueController, CatalogueImageController);
  }
}
