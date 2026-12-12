import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { isUUID } from 'class-validator';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  validatedImage,
  type UploadedImage,
} from '../catalogue/catalogue-media.service.js';
import type { AtelierRequestDto } from './atelier.dto.js';

@Injectable()
export class AtelierService {
  constructor(private readonly prisma: PrismaService) {}

  async create(input: AtelierRequestDto, photos: UploadedImage[]) {
    const { reference, pieces, ...details } = input;
    const positions = [
      ...pieces.flatMap(({ photo, detail }) =>
        detail === -1 ? [photo] : [photo, detail],
      ),
    ];
    if (reference !== -1) positions.push(reference);
    if (
      positions.length !== photos.length ||
      new Set(positions).size !== photos.length ||
      positions.some((position) => position < 0 || position >= photos.length)
    ) {
      throw new BadRequestException(
        'Each piece needs its own photo. Check your attachments and try again.',
      );
    }
    const digest = createHash('sha256').update(JSON.stringify(input));
    for (const photo of photos) {
      digest.update(createHash('sha256').update(photo.buffer).digest());
    }
    const requestHash = digest.digest('hex');
    const existing = await this.prisma.atelierTransformation.findUnique({
      where: { id: details.id },
      select: { id: true, requestHash: true },
    });
    if (existing) return this.confirm(existing, requestHash);

    const images = [];
    for (const [position, photo] of photos.entries()) {
      const image = await validatedImage(photo);
      images.push({
        position,
        bytes: image.buffer,
        contentType: `image/${image.format}`,
      });
    }
    try {
      return await this.prisma.atelierTransformation.create({
        data: {
          ...details,
          // A plain JSON brief preserves the position of each attachment.
          pieces: { pieces: pieces.map((piece) => ({ ...piece })), reference },
          requestHash,
          photos: { create: images },
        },
        select: { id: true },
      });
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== 'P2002'
      )
        throw error;
      const saved = await this.prisma.atelierTransformation.findUniqueOrThrow({
        where: { id: details.id },
        select: { id: true, requestHash: true },
      });
      return this.confirm(saved, requestHash);
    }
  }

  private confirm(
    saved: { id: string; requestHash: string },
    requestHash: string,
  ) {
    if (saved.requestHash !== requestHash) {
      throw new ConflictException(
        'The original request was already received. Submit these changes as a new request.',
      );
    }
    return { id: saved.id };
  }

  async list(before?: string) {
    if (before !== undefined && !isUUID(before, '4')) {
      throw new BadRequestException('Invalid request cursor');
    }
    const rows = await this.prisma.atelierTransformation.findMany({
      take: 31,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(before ? { cursor: { id: before }, skip: 1 } : {}),
      select: { id: true, name: true, form: true, createdAt: true },
    });
    const items = rows.slice(0, 30);
    return { items, next: rows.length > 30 ? items.at(-1)?.id : null };
  }

  async detail(id: string) {
    const request = await this.prisma.atelierTransformation.findUnique({
      where: { id },
      omit: { requestHash: true },
    });
    if (!request)
      throw new NotFoundException('Transformation request not found');
    return request;
  }

  async photo(id: string, position: number) {
    const photo = await this.prisma.atelierTransformationPhoto.findUnique({
      where: { transformationId_position: { transformationId: id, position } },
    });
    if (!photo) throw new NotFoundException('Photo not found');
    return photo;
  }
}
