import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  MetalCategory,
  Prisma,
  type MetalRate,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../auth/audit.service.js';
import type {
  AuthenticatedPrincipal,
  RequestContext,
} from '../auth/auth.types.js';
import { PricingService } from '../pricing/pricing.service.js';
import type {
  CreateMetalRateDto,
  ListMetalRatesDto,
} from './metal-rates.dto.js';

function serialize(rate: MetalRate) {
  return {
    ...rate,
    rateAmount: rate.rateAmount.toFixed(6),
    basisWeight: rate.basisWeight.toFixed(6),
    effectiveAt: rate.effectiveAt.toISOString(),
    recordedAt: rate.recordedAt.toISOString(),
  };
}

@Injectable()
export class MetalRatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly pricing: PricingService,
  ) {}

  private transaction<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
    isolationLevel?: Prisma.TransactionIsolationLevel,
  ): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        // The installed adapter sends DateTime parameters without an offset and
        // decodes date results as UTC. Scope the required session timezone to this
        // transaction; do not change connection state for other modules.
        await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
        return work(tx);
      },
      { isolationLevel },
    );
  }

  async create(
    input: CreateMetalRateDto,
    actor: AuthenticatedPrincipal,
    context: RequestContext,
  ) {
    try {
      return await this.transaction(async (tx) => {
        // The existing unique index serializes competing inserts for category/INR/time,
        // including inserts with different bases. No application precheck is relied on.
        const rate = await tx.metalRate.create({
          data: {
            metalCategory: input.metalCategory,
            rateAmount: new Prisma.Decimal(input.rateAmount),
            currencyCode: 'INR',
            basisWeight: new Prisma.Decimal(input.basisWeight),
            basisUnit: input.basisUnit,
            effectiveAt: new Date(input.effectiveAt),
            recordedByStaffId: actor.subjectId,
            note: input.note,
          },
        });
        const result = serialize(rate);
        await this.audit.recordWith(tx, {
          eventType: 'pricing.metal_rate.created',
          actorSubjectType: 'ADMIN',
          actorAdminUserId: actor.subjectId,
          sessionId: actor.sessionId,
          targetType: 'MetalRate',
          targetId: rate.id,
          context,
          metadata: { after: result },
        });
        return result;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'A rate already exists for this metal category, currency and effective timestamp',
        );
      }
      throw error;
    }
  }

  async get(id: string) {
    return this.transaction(async (tx) => {
      const rate = await tx.metalRate.findUnique({ where: { id } });
      if (!rate) throw new NotFoundException('Metal rate not found');
      return serialize(rate);
    });
  }

  async list(query: ListMetalRatesDto) {
    const where: Prisma.MetalRateWhereInput = {
      metalCategory: query.metalCategory,
      basisUnit: query.basisUnit,
      effectiveAt: {
        gte: query.effectiveAtFrom
          ? new Date(query.effectiveAtFrom)
          : undefined,
        lte: query.effectiveAtTo ? new Date(query.effectiveAtTo) : undefined,
      },
      recordedAt: {
        gte: query.recordedAtFrom ? new Date(query.recordedAtFrom) : undefined,
        lte: query.recordedAtTo ? new Date(query.recordedAtTo) : undefined,
      },
    };
    return this.transaction(async (tx) => {
      const items = await tx.metalRate.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: [
          { effectiveAt: 'desc' },
          { recordedAt: 'desc' },
          { id: 'desc' },
        ],
      });
      const total = await tx.metalRate.count({ where });
      return {
        items: items.map(serialize),
        total,
        page: query.page,
        limit: query.limit,
      };
    }, 'RepeatableRead');
  }

  current() {
    return this.transaction(async (tx) => {
      const [clock] = await tx.$queryRaw<
        { asOf: Date }[]
      >`SELECT CURRENT_TIMESTAMP AS "asOf"`;
      const items = [];
      for (const metalCategory of Object.values(MetalCategory)) {
        const rate = await this.pricing.currentMetalRate(tx, metalCategory);
        items.push({
          metalCategory,
          status: rate
            ? ('AVAILABLE' as const)
            : ('CURRENT_METAL_RATE_UNAVAILABLE' as const),
          rate: rate ? serialize(rate) : null,
        });
      }
      return { asOf: clock!.asOf.toISOString(), items };
    }, 'RepeatableRead');
  }
}
