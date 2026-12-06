import { AsyncLocalStorage } from 'node:async_hooks';
import { ServiceUnavailableException } from '@nestjs/common';

interface Deadline {
  expiresAt: number;
  signal?: AbortSignal;
  reserveMs: number;
}
const deadlines = new AsyncLocalStorage<Deadline>();

// Cancellation stops new remote work. Never race a database commit against a timer:
// a lost HTTP response does not mean the transaction rolled back.
export function withMediaDeadline<T>(
  milliseconds: number,
  work: () => T,
  signal?: AbortSignal,
  reserveMs = 30_000,
): T {
  return deadlines.run(
    { expiresAt: Date.now() + milliseconds, signal, reserveMs },
    work,
  );
}

export function checkMediaDeadline() {
  const deadline = deadlines.getStore();
  if (
    deadline &&
    (deadline.signal?.aborted || Date.now() >= deadline.expiresAt)
  )
    throw new ServiceUnavailableException(
      'Media request interrupted. Refresh the product before retrying.',
    );
}

// Bound acquisition plus transaction execution by the remaining request time.
// Prisma observes the commit outcome; do not race a mutation against cancellation.
export function mediaTransactionOptions() {
  checkMediaDeadline();
  const deadline = deadlines.getStore();
  if (!deadline) return undefined;
  const remaining = Math.floor(deadline.expiresAt - Date.now() - 1_000);
  if (remaining < 2)
    throw new ServiceUnavailableException(
      'Media request deadline reached. Refresh the product before retrying.',
    );
  const maxWait = Math.min(10_000, Math.floor(remaining / 2));
  return { maxWait, timeout: Math.min(15_000, remaining - maxWait) };
}

// A read may finish after cancellation, but it cannot create or delete an asset.
// Mutations deliberately do not use this race: their commit outcome must be observed.
export async function mediaRead<T>(read: () => Promise<T>): Promise<T> {
  checkMediaDeadline();
  const deadline = deadlines.getStore();
  if (!deadline) return read();
  const timeout = AbortSignal.timeout(
    Math.max(1, deadline.expiresAt - Date.now()),
  );
  const signal = deadline.signal
    ? AbortSignal.any([timeout, deadline.signal])
    : timeout;
  let abort: () => void = () => {};
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_resolve, reject) => {
        abort = () =>
          reject(
            new ServiceUnavailableException(
              'Media request interrupted. Refresh the product before retrying.',
            ),
          );
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export function mediaOperationSignal(maximumMs = 15_000): AbortSignal {
  checkMediaDeadline();
  const deadline = deadlines.getStore();
  const remaining = deadline
    ? Math.min(maximumMs, deadline.expiresAt - Date.now() - deadline.reserveMs)
    : maximumMs;
  if (remaining <= 0)
    throw new ServiceUnavailableException(
      'Media request deadline reached. Refresh the product before retrying.',
    );
  const timeout = AbortSignal.timeout(Math.floor(remaining));
  return deadline?.signal
    ? AbortSignal.any([timeout, deadline.signal])
    : timeout;
}
