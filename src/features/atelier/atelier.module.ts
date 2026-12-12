import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { AuthModule } from '../auth/auth.module.js';
import {
  AtelierController,
  AtelierStaffController,
} from './atelier.controller.js';
import { AtelierService } from './atelier.service.js';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [AtelierController, AtelierStaffController],
  providers: [AtelierService],
})
export class AtelierModule {}
