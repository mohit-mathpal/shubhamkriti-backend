import { EventEmitter } from 'node:events';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { MediaDeadlineMiddleware } from './media-deadline.middleware.js';
import { mediaOperationSignal } from './media-deadline.js';

describe('Media HTTP deadline boundary', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  function fixture(headers = {}) {
    const request = Object.assign(new EventEmitter(), {
      headers,
      complete: false,
      destroy: vi.fn(),
    });
    const response = Object.assign(new EventEmitter(), {
      writableFinished: false,
    });
    const middleware = new MediaDeadlineMiddleware(
      new ConfigService({ MEDIA_REQUEST_TIMEOUT_MS: 60_000 }),
    );
    return {
      request,
      response,
      run: (next: () => void) =>
        middleware.use(
          request as unknown as Request,
          response as unknown as Response,
          next,
        ),
    };
  }
  it.each(['aborted', 'close'])(
    'cancels provider work on an interrupted %s event',
    (event) => {
      const f = fixture();
      f.run(() => {
        const signal = mediaOperationSignal();
        (event === 'aborted' ? f.request : f.response).emit(event);
        expect(signal.aborted).toBe(true);
      });
    },
  );
  it('ignores response closure after a successful response and releases request listeners', () => {
    const f = fixture();
    f.run(() => {
      const signal = mediaOperationSignal();
      f.response.writableFinished = true;
      f.response.emit('finish');
      f.response.emit('close');
      expect(signal.aborted).toBe(false);
      expect(f.request.listenerCount('aborted')).toBe(0);
    });
  });
  it('caps a forged budget at the backend maximum and preserves a smaller forwarded budget', () => {
    const f = fixture({ 'x-media-budget-ms': '999999' });
    f.run(() => {
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
      expect(() => mediaOperationSignal()).toThrow('deadline');
    });
    vi.restoreAllMocks();
    fixture({ 'x-media-budget-ms': '1000' }).run(() => {
      expect(() => mediaOperationSignal()).toThrow('deadline');
    });
  });
  it('stops an incomplete multipart body at the absolute receipt deadline', () => {
    vi.useFakeTimers();
    const f = fixture({ 'x-media-budget-ms': '1000' });
    f.run(() => {});
    vi.advanceTimersByTime(1000);
    expect(f.request.destroy).toHaveBeenCalledOnce();
    f.response.emit('close');
    expect(f.request.listenerCount('end')).toBe(0);
  });
  it('does not destroy a socket after receipt while persistence may be committing', () => {
    vi.useFakeTimers();
    const f = fixture({ 'x-media-budget-ms': '1000' });
    f.run(() => {});
    f.request.complete = true;
    f.request.emit('end');
    vi.advanceTimersByTime(1000);
    expect(f.request.destroy).not.toHaveBeenCalled();
    f.response.emit('finish');
    expect(f.request.listenerCount('end')).toBe(0);
  });
});
