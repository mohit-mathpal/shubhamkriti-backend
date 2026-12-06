import {
  checkMediaDeadline,
  mediaOperationSignal,
  mediaTransactionOptions,
  withMediaDeadline,
} from './media-deadline.js';

describe('Media deadlines', () => {
  afterEach(() => vi.useRealTimers());
  it('passes remaining time instead of restarting the timeout for each operation', () => {
    vi.useFakeTimers();
    withMediaDeadline(60_000, () => {
      vi.setSystemTime(Date.now() + 29_000);
      const signal = mediaOperationSignal();
      expect(signal.aborted).toBe(false);
      vi.setSystemTime(Date.now() + 1_001);
      expect(() => mediaOperationSignal()).toThrow('deadline');
    });
  });
  it('stops new provider work on disconnect but permits independently bounded compensation', () => {
    const disconnect = new AbortController();
    withMediaDeadline(
      60_000,
      () => {
        disconnect.abort();
        expect(() => checkMediaDeadline()).toThrow('interrupted');
        withMediaDeadline(
          10_000,
          () => expect(mediaOperationSignal().aborted).toBe(false),
          undefined,
          0,
        );
      },
      disconnect.signal,
    );
  });
  it('bounds database acquisition and execution together and reserves response time', () => {
    vi.useFakeTimers();
    withMediaDeadline(60_000, () => {
      expect(mediaTransactionOptions()).toEqual({
        maxWait: 10_000,
        timeout: 15_000,
      });
      vi.setSystemTime(Date.now() + 56_000);
      expect(mediaTransactionOptions()).toEqual({
        maxWait: 1_500,
        timeout: 1_500,
      });
      vi.setSystemTime(Date.now() + 3_000);
      expect(() => mediaTransactionOptions()).toThrow('deadline');
    });
  });
});
