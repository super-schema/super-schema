/** FIFO concurrency limit: at most `limit` pieces of work run at once; the rest wait in order. */
export function createSemaphore(limit: number): <T>(work: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  // A released slot passes straight to the next waiter (it is never returned to the pool), so a call arriving before the waiter
  // resumes cannot take it and push the number of running work items past `limit`.
  const release = () => { const next = waiting.shift(); if (next) next(); else active--; };
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try { return await work(); } finally { release(); }
  };
}
