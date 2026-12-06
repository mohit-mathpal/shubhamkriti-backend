import { AsyncLocalStorage } from 'node:async_hooks';
import type { OutgoingHttpHeader, OutgoingHttpHeaders } from 'node:http';
import { Logger } from '@nestjs/common';
import type { RequestHandler } from 'express';

type Stage =
  | 'transactionReady'
  | 'transaction'
  | 'productAndRelations'
  | 'exactCount'
  | 'metalRates'
  | 'pricing'
  | 'availability'
  | 'media'
  | 'handlerDone';

const timings = new AsyncLocalStorage<Map<Stage, number>>();

export function catalogueMark(stage: Stage, milliseconds: number) {
  const stages = timings.getStore();
  if (stages) stages.set(stage, (stages.get(stage) ?? 0) + milliseconds);
}

export async function catalogueStage<T>(stage: Stage, work: () => Promise<T>) {
  if (!timings.getStore()) return work();
  const started = performance.now();
  try {
    return await work();
  } finally {
    catalogueMark(stage, performance.now() - started);
  }
}

/** Opt-in operational timing. Paths, query parameters and SQL are never logged. */
export function catalogueTiming(prefix: string): RequestHandler {
  const logger = new Logger('CatalogueTiming');
  const products = `/${prefix}/catalogue/products`;
  const listing = `/${prefix}/catalogue/listing`;
  return (request, response, next) => {
    if (request.method !== 'GET') return next();
    const path = request.path.replace(/\/$/, '');
    const suffix = path.startsWith(`${products}/`)
      ? path.slice(products.length + 1).split('/')
      : [];
    const route =
      path === listing
        ? 'listing'
        : path === products
          ? 'list'
          : suffix.length === 1
            ? 'detail'
            : suffix.length === 2 &&
                ['identity', 'purchase'].includes(suffix[1]!)
              ? suffix[1]
              : undefined;
    if (!route) return next();

    const started = performance.now();
    const stages = new Map<Stage, number>();
    let headersMs: number | undefined;
    const writeHead = response.writeHead;
    response.writeHead = (
      ...args: [
        statusCode: number,
        statusMessageOrHeaders?:
          string | OutgoingHttpHeaders | OutgoingHttpHeader[],
        headers?: OutgoingHttpHeaders | OutgoingHttpHeader[],
      ]
    ) => {
      headersMs ??= performance.now() - started;
      return Reflect.apply(writeHead, response, args) as typeof response;
    };
    response.once('close', () => {
      const handlerDone = stages.get('handlerDone');
      stages.delete('handlerDone');
      logger.log({
        route,
        status: response.statusCode,
        completed: response.writableFinished,
        headersMs,
        responseMs: performance.now() - started,
        // Includes Nest/Express response processing and JSON serialization.
        afterHandlerMs:
          headersMs !== undefined && handlerDone !== undefined
            ? headersMs - handlerDone + started
            : undefined,
        stagesMs: Object.fromEntries(stages),
      });
    });
    timings.run(stages, next);
  };
}
