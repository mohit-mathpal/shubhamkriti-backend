import {
  UnauthorizedException,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AtelierController,
  AtelierStaffController,
} from '../src/features/atelier/atelier.controller.js';
import { AtelierService } from '../src/features/atelier/atelier.service.js';
import {
  AccessGuardService,
  AdminAuthGuard,
  PermissionGuard,
} from '../src/features/auth/auth.guards.js';
import type { AuthenticatedRequest } from '../src/features/auth/auth.types.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

describe('Atelier consultations', () => {
  const customerPath = '/api/v1/atelier/transformations';
  const staffPath = '/api/v1/admin/atelier/transformations';
  let app: INestApplication;
  let prisma: PrismaClient;
  let admin: Client;
  let created = false;
  const database = `atelier_test_${randomUUID().replaceAll('-', '')}`;
  let photo: Buffer;

  beforeAll(async () => {
    const url = new URL(process.env.TEST_POSTGRES_ADMIN_URL!);
    admin = new Client({ connectionString: url.href });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${database}"`);
    created = true;
    url.pathname = `/${database}`;
    const setup = new Client({ connectionString: url.href });
    await setup.connect();
    try {
      await setup.query(
        await readFile(
          new URL(
            '../prisma/migrations/20261212010000_atelier_transformations/migration.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      );
    } finally {
      await setup.end();
    }
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: url.href }),
    });
    const module = await Test.createTestingModule({
      controllers: [AtelierController, AtelierStaffController],
      providers: [
        AtelierService,
        AdminAuthGuard,
        PermissionGuard,
        { provide: PrismaService, useValue: prisma },
        {
          provide: AccessGuardService,
          useValue: {
            authenticate(req: AuthenticatedRequest) {
              const authorization = req.headers.authorization;
              if (!authorization) throw new UnauthorizedException();
              return {
                subjectType: 'ADMIN',
                permissions: new Set(
                  authorization === 'Bearer reader' ? ['customers.read'] : [],
                ),
              };
            },
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    photo = await sharp({
      create: { width: 48, height: 48, channels: 3, background: '#9a763c' },
    })
      .webp()
      .toBuffer();
  });
  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    try {
      if (created)
        await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
    } finally {
      await admin?.end();
    }
  });

  function submit(id: string, bytes: Buffer, attachments = 9) {
    const client = request(app.getHttpServer())
      .post(customerPath)
      .field(
        'brief',
        JSON.stringify({
          id,
          name: 'Atelier customer',
          email: 'atelier@example.test',
          phone: '',
          form: 'Pendant',
          direction: 'Sculptural',
          notes: 'Use the emerald',
          pieces: Array.from({ length: 4 }, (_, index) => ({
            type: 'Ring',
            purity: 'Unknown',
            weight: '',
            notes: '',
            preserveStones: true,
            photo: index * 2,
            detail: index * 2 + 1,
          })),
          reference: 8,
        }),
      );
    for (let index = 0; index < attachments; index++) {
      client.attach('photos', bytes, {
        filename: 'gold.webp',
        contentType: 'image/webp',
      });
    }
    return client;
  }

  it('validates the entire brief before saving and accepts concurrent retries once', async () => {
    await submit(randomUUID(), photo, 8).expect(400);
    await submit(randomUUID(), Buffer.from('invalid image')).expect(415);
    const id = randomUUID();
    await Promise.all([
      submit(id, photo).expect(201, { id }),
      submit(id, photo).expect(201, { id }),
    ]);
    await submit(id, Buffer.from('different bytes')).expect(409);
    expect(await prisma.atelierTransformation.count()).toBe(1);
    expect(await prisma.atelierTransformationPhoto.count()).toBe(9);
  });

  it('only exposes briefs and photo bytes to authorized staff', async () => {
    const id = randomUUID();
    await submit(id, photo).expect(201, { id });
    const api = request(app.getHttpServer());
    const path = `${staffPath}/${id}/photos/8`;
    const allowed = 'Bearer reader';
    await api.get(staffPath).expect(401);
    await api.get(path).expect(401);
    await api
      .get(path)
      .set('Authorization', 'Bearer no-permission')
      .expect(403);
    const result = await api
      .get(`${staffPath}/${id}`)
      .set('Authorization', allowed)
      .expect(200);
    expect(result.body.pieces.reference).toBe(8);
    expect(result.body).not.toHaveProperty('requestHash');
    await api
      .get(path)
      .set('Authorization', allowed)
      .expect('Cache-Control', 'private, no-store')
      .expect('Content-Type', 'image/webp')
      .expect(200);
  });
});
