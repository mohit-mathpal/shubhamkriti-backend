import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  DevelopmentDeliveryService,
  ResendPasswordResetDeliveryService,
} from '../auth/delivery.service.js';
@Injectable()
export class CommerceNotificationWorker {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly development: DevelopmentDeliveryService,
    private readonly resend: ResendPasswordResetDeliveryService,
  ) {}
  @Interval(10000)
  async tick() {
    // Bounded delivery work; this worker never polls payments or refunds.
    for (let n = 0; n < 10; n++) {
      try {
        if (!(await this.deliverOne())) return;
      } catch {
        return;
      }
    }
  }
  async deliverOne() {
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<
          { id: string }[]
        >`SELECT "id" FROM "CommerceNotification" WHERE "status" IN ('QUEUED', 'RETRY') AND "nextAttemptAt" <= CURRENT_TIMESTAMP ORDER BY "createdAt", "id" LIMIT 1 FOR UPDATE SKIP LOCKED`;
        if (!rows[0]) return false;
        const job = await tx.commerceNotification.findUniqueOrThrow({
          where: { id: rows[0].id },
          include: { order: true },
        });
        let status: string;
        const adapter = this.config.get<string>(
          'PASSWORD_RESET_DELIVERY_ADAPTER',
        );
        if (!job.order.email) status = 'SKIPPED_NO_EMAIL';
        else if (
          job.attempts >= 10 ||
          job.createdAt < new Date(Date.now() - 23 * 60 * 60 * 1000)
        )
          status = 'MANUAL_RETRY_REQUIRED';
        else {
          const title =
            job.kind === 'PAYMENT_CONFIRMED'
              ? 'Full payment verified'
              : job.kind === 'REFUND_INITIATED'
                ? 'Refund initiated'
                : job.kind === 'REFUND_PROCESSED'
                  ? 'Refund processed'
                  : 'Refund could not be processed';
          const text = `${title} for order ${job.order.publicId}. View your order for current payment and refund history. Commercial fulfilment status is shown separately.`;
          try {
            if (adapter === 'development') {
              await this.development.deliverCommerce(
                job.order.email,
                title,
                text,
                job.deduplicationKey,
              );
              status = 'DEVELOPMENT_ACCEPTED';
            } else if (adapter === 'resend') {
              await this.resend.deliverCommerce(
                job.order.email,
                title,
                text,
                job.deduplicationKey,
              );
              status = 'PROVIDER_ACCEPTED';
            } else throw new Error('Delivery not configured');
          } catch {
            status = 'RETRY';
          }
        }
        await tx.commerceNotification.update({
          where: { id: job.id },
          data: {
            status,
            attempts: { increment: 1 },
            nextAttemptAt: new Date(
              Date.now() +
                Math.min(3600000, 10000 * 2 ** Math.min(job.attempts, 8)),
            ),
          },
        });
        return true;
      },
      { timeout: 15000 },
    );
  }
}
