import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { AuthSubjectType, RequestContext } from './auth.types.js';

type AuditClient = PrismaService | Prisma.TransactionClient;

export interface AuditEventInput {
  eventType: string;
  actorSubjectType?: AuthSubjectType;
  actorAdminUserId?: string;
  actorCustomerAccountId?: string;
  sessionId?: string;
  targetType?: string;
  targetId?: string;
  context?: RequestContext;
  metadata?: Prisma.InputJsonValue;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  record(input: AuditEventInput): Promise<unknown> {
    return this.recordWith(this.prisma, input);
  }

  recordWith(client: AuditClient, input: AuditEventInput): Promise<unknown> {
    return client.authAuditEvent.create({
      data: {
        eventType: input.eventType,
        actorSubjectType: input.actorSubjectType,
        actorAdminUserId: input.actorAdminUserId,
        actorCustomerAccountId: input.actorCustomerAccountId,
        sessionId: input.sessionId,
        targetType: input.targetType,
        targetId: input.targetId,
        ipAddress: input.context?.ipAddress,
        userAgent: input.context?.userAgent,
        metadata: input.metadata,
      },
    });
  }
}
