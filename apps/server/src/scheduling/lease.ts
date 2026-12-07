import type { Sql } from "../db/client.ts";

export type LeaseTiming = {
  leaseMs: number;
  heartbeatMs: number;
  marginMs: number;
};

export type Lease = {
  epoch: number;
  // Aborts once the lease margin is lost: stop Forge requests and the runner.
  signal: AbortSignal;
  // Check before every state change and every Forge write.
  verify(): Promise<boolean>;
};

type LeaseKey = { changeRequestId: number; owner: string; epoch: number };

export function holdLease(
  sql: Sql,
  key: LeaseKey,
  timing: LeaseTiming,
  acquiredAt: number,
) {
  const controller = new AbortController();
  let marginTimer: NodeJS.Timeout | undefined;

  function lose(reason: string) {
    clearInterval(heartbeat);
    clearTimeout(marginTimer);
    if (!controller.signal.aborted) controller.abort(new Error(reason));
  }

  // Local time taken before the request that set the expiry, so the deadline
  // errs early whatever the request's latency.
  function renewedAt(localTime: number) {
    clearTimeout(marginTimer);
    const deadline = localTime + timing.leaseMs - timing.marginMs;
    marginTimer = setTimeout(
      () => lose("lease margin lost"),
      Math.max(0, deadline - Date.now()),
    );
  }

  async function renew() {
    const sentAt = Date.now();
    try {
      const [row] = await sql`
        update change_request set
          lease_expires_at = now() + ${timing.leaseMs}::int * interval '1 millisecond',
          lease_heartbeat_at = now()
        where id = ${key.changeRequestId}
          and lease_owner = ${key.owner} and lease_epoch = ${key.epoch}
        returning id`;
      if (controller.signal.aborted) return;
      if (row) renewedAt(sentAt);
      else lose("lease taken over");
    } catch {
      // The margin timer decides; a failed renewal only stops extending it.
    }
  }

  renewedAt(acquiredAt);
  const heartbeat = setInterval(renew, timing.heartbeatMs);

  const lease: Lease = {
    epoch: key.epoch,
    signal: controller.signal,
    async verify() {
      if (controller.signal.aborted) return false;
      const [row] = await sql`
        select 1 from change_request
        where id = ${key.changeRequestId} and lease_owner = ${key.owner}
          and lease_epoch = ${key.epoch} and lease_expires_at > now()`;
      return row !== undefined && !controller.signal.aborted;
    },
  };

  return {
    lease,
    stop() {
      clearInterval(heartbeat);
      clearTimeout(marginTimer);
    },
  };
}
