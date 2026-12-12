/**
 * Latched poll/notify sleep for background workers. A `notify()` that lands
 * while work is in flight still cuts the next `wait()` short once `reset()`
 * is called at the start of the loop iteration.
 */
export function createWakeup(pollMs: number) {
  let notified = false;
  let wake: (() => void) | undefined;
  return {
    reset() {
      notified = false;
    },
    notify() {
      notified = true;
      wake?.();
    },
    wait() {
      return new Promise<void>((resolve) => {
        if (notified) return resolve();
        const timer = setTimeout(done, pollMs);
        function done() {
          clearTimeout(timer);
          wake = undefined;
          resolve();
        }
        wake = done;
      });
    },
  };
}
