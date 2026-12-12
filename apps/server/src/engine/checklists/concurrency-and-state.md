Check async, state, and concurrency changes for:
- Race conditions: check-then-act outside a transaction or lock, lost updates, or non-idempotent retries.
- Resource & lifecycle leaks: missing `finally` cleanup for locks, timers, file handles, streams, or DB connections; unhandled promise rejections in background tasks or `Promise.all`.
- Unbounded memory: module-level `Map`/`Set`/caches that grow without eviction or caps, and missing cancellation (`AbortSignal`) propagation.
