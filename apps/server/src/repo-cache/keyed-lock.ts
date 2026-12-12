/** In-process mutex per key. `run` queues synchronously, so a `busy` check followed by `run` in the same tick cannot race. */
export function keyedLock() {
  const tails = new Map<string, Promise<void>>();
  return {
    busy: (key: string) => tails.has(key),
    async run<T>(key: string, work: () => Promise<T>): Promise<T> {
      const previous = tails.get(key) ?? Promise.resolve();
      const { promise: current, resolve: release } =
        Promise.withResolvers<void>();
      const tail = previous.then(() => current);
      tails.set(key, tail);
      await previous;
      try {
        return await work();
      } finally {
        release();
        if (tails.get(key) === tail) tails.delete(key);
      }
    },
  };
}
