import type { PrintMockup, PrintsNamespace } from './types/prints.js';

type WaitOperation = PrintsNamespace['mockups']['wait'];

export async function waitForPrintMockup(
  read: (signal: AbortSignal) => Promise<PrintMockup>,
  { timeoutMs = 120_000, signal: callerSignal }: Parameters<WaitOperation>[1] = {},
): ReturnType<WaitOperation> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw new RangeError('Mockup wait timeout must be a positive integer within the timer range.');
  }

  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = callerSignal === undefined ? timeout : AbortSignal.any([callerSignal, timeout]);
  while (true) {
    signal.throwIfAborted();
    const preview = await read(signal);
    signal.throwIfAborted();
    if (preview.status === 'completed') {
      if (preview.result === undefined) throw new Error(`Completed print mockup ${preview.id} has no image.`);
      return { ...preview, status: 'completed', result: preview.result };
    }
    if (preview.status === 'failed') throw new Error(`Print mockup ${preview.id} failed.`);
    await delayUntilNextPoll(signal);
  }
}

function delayUntilNextPoll(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, 3000);
    signal.addEventListener('abort', cancel, { once: true });
  });
}
