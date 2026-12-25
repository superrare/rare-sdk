// A timeout ends observation only. Resuming the same opening never sends a transaction.
export async function waitForAllocation<T extends { status: number }>(
  read: () => Promise<T>, timeoutMs: number, caller?: AbortSignal,
): Promise<T> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647) {
    throw new RangeError('Invalid Packs wait timeout.');
  }
  const timer = AbortSignal.timeout(timeoutMs);
  const signal = caller ? AbortSignal.any([timer, caller]) : timer;
  while (true) {
    signal.throwIfAborted();
    const opening = await read();
    signal.throwIfAborted();
    if (opening.status === 0) throw new Error('Unknown opening.');
    if (opening.status !== 1) return opening;
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        clearTimeout(poll);
        reject(new Error('Packs wait interrupted. Resume this opening by ID.'));
      };
      const poll = setTimeout(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      }, 3000);
      signal.addEventListener('abort', abort, { once: true });
    });
  }
}
