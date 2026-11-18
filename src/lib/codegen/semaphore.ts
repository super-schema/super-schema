/** FIFO concurrency limit: at most `limit` pieces of work run at once; the rest wait in order. */
export function createSemaphore(limit: number): <T>(work: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  const release = () => { active--; waiting.shift()?.(); };
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    active++;
    try { return await work(); } finally { release(); }
  };
}
