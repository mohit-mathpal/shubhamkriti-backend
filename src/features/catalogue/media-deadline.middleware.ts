import { Injectable, type NestMiddleware } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response, NextFunction } from 'express';
import { withMediaDeadline } from './media-deadline.js';

@Injectable()
export class MediaDeadlineMiddleware implements NestMiddleware {
  constructor(private readonly config: ConfigService) {}

  use(request: Request, response: Response, next: NextFunction) {
    const configured = Number(
      this.config.get('MEDIA_REQUEST_TIMEOUT_MS') ?? 60_000,
    );
    const forwarded = Number(request.headers['x-media-budget-ms']);
    const budget =
      Number.isSafeInteger(forwarded) && forwarded > 0
        ? Math.min(configured, forwarded)
        : configured;
    const disconnected = new AbortController();
    const abort = () => disconnected.abort();
    // An incomplete body cannot have reached the upload handler. Bound receipt
    // separately so a slow multipart stream cannot outlive the request budget.
    // After receipt, never destroy a socket on a timer while a commit is in flight.
    const receiptTimeout = setTimeout(() => {
      if (request.complete || request.readableEnded) return;
      abort();
      request.destroy();
    }, budget);
    receiptTimeout.unref();
    const received = () => clearTimeout(receiptTimeout);
    const cleanup = () => {
      received();
      request.off('end', received);
      request.off('aborted', abort);
      response.off('close', closed);
      response.off('finish', cleanup);
    };
    const closed = () => {
      if (!response.writableFinished) abort();
      cleanup();
    };
    request.once('end', received);
    request.once('aborted', abort);
    response.once('close', closed);
    response.once('finish', cleanup);
    withMediaDeadline(
      budget,
      next,
      disconnected.signal,
      request.method === 'GET' ? 5_000 : 30_000,
    );
  }
}
