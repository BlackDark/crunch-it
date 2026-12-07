import type postgres from "postgres";
import type { Sql } from "../db/client.ts";

export type NoteTiming = {
  /** How long a claim holds before another worker may take the event. */
  claimMs: number;
  pollMs: number;
  /** Backoff after the first, second, ... failed attempt. */
  backoffMs: number[];
  maxAttempts: number;
};

export const defaultNoteTiming: NoteTiming = {
  claimMs: 60_000,
  pollMs: 5_000,
  backoffMs: [15_000, 60_000],
  maxAttempts: 3,
};

export type NoteClaim = {
  eventId: number;
  changeRequestId: number;
  payload: unknown;
  owner: string;
  attempts: number;
};

export type NoteOutcome = "ignored" | "scheduled" | "refused" | "command";

type Oldest = {
  id: string;
  payload: unknown;
  claimedBy: string | null;
  expired: boolean;
  waiting: boolean;
  attempts: number;
};

type Fence = Pick<NoteClaim, "eventId" | "owner" | "attempts">;

const fence = (tx: postgres.Sql | postgres.TransactionSql, claim: Fence) =>
  tx`id = ${claim.eventId} and processed_at is null
    and claimed_by = ${claim.owner} and attempts = ${claim.attempts}`;

/**
 * Claims the oldest unprocessed Note event of one change request, under a
 * lock on its row, so notes of one change request are processed in order and
 * one at a time. An expired claim at the attempt cap (a worker that crashed
 * each time) ends `failed` here, and the next note is claimed instead.
 */
export function claimNoteEvent(
  sql: Sql,
  owner: string,
  timing: NoteTiming,
): Promise<NoteClaim | undefined> {
  return sql.begin(async (tx) => {
    for (let tries = 0; tries < 10; tries++) {
      const [changeRequest] = await tx<{ id: string }[]>`
        select cr.id from (
          select distinct on (change_request_id) change_request_id, id,
                 claimed_by, claim_expires_at, not_before
          from event where kind = 'note' and processed_at is null
          order by change_request_id, id) e
        join change_request cr on cr.id = e.change_request_id
        where (e.claimed_by is null or e.claim_expires_at <= now())
          and (e.not_before is null or e.not_before <= now())
        order by e.id limit 1
        for update of cr skip locked`;
      if (!changeRequest) return undefined;
      const [oldest] = await tx<Oldest[]>`
        select id, payload, claimed_by as "claimedBy", attempts,
               coalesce(claim_expires_at <= now(), false) as expired,
               coalesce(not_before > now(), false) as waiting
        from event
        where change_request_id = ${changeRequest.id} and kind = 'note'
          and processed_at is null
        order by id limit 1
        for update`;
      if (!oldest || oldest.waiting) continue;
      if (oldest.claimedBy !== null && !oldest.expired) continue;
      if (oldest.claimedBy !== null && oldest.attempts >= timing.maxAttempts) {
        await tx`
          update event set processed_at = now(), outcome = 'failed'
          where ${fence(tx, {
            eventId: Number(oldest.id),
            owner: oldest.claimedBy,
            attempts: oldest.attempts,
          })}`;
        continue;
      }
      const [claimed] = await tx<{ attempts: number }[]>`
        update event set claimed_by = ${owner},
          claim_expires_at = now() + ${timing.claimMs}::int * interval '1 millisecond',
          attempts = attempts + 1
        where id = ${oldest.id}
        returning attempts`;
      return {
        eventId: Number(oldest.id),
        changeRequestId: Number(changeRequest.id),
        payload: oldest.payload,
        owner,
        attempts: claimed?.attempts ?? oldest.attempts + 1,
      };
    }
    return undefined;
  });
}

/** Marks the event processed; false when the claim is no longer this worker's. */
export async function finishNoteEvent(
  tx: postgres.TransactionSql,
  claim: NoteClaim,
  outcome: NoteOutcome,
) {
  const [row] = await tx`
    update event set processed_at = now(), outcome = ${outcome},
      claim_expires_at = null
    where ${fence(tx, claim)}
    returning id`;
  return row !== undefined;
}

export async function failNoteEvent(sql: Sql, claim: NoteClaim) {
  await sql`
    update event set processed_at = now(), outcome = 'failed',
      claim_expires_at = null
    where ${fence(sql, claim)}`;
}

/** Releases the claim with a backoff, or fails the event at the attempt cap. */
export async function backOffNoteEvent(
  sql: Sql,
  claim: NoteClaim,
  timing: NoteTiming,
) {
  if (claim.attempts >= timing.maxAttempts) return failNoteEvent(sql, claim);
  const delay =
    timing.backoffMs[Math.min(claim.attempts, timing.backoffMs.length) - 1] ??
    0;
  await sql`
    update event set claimed_by = null, claim_expires_at = null,
      not_before = now() + ${delay}::int * interval '1 millisecond'
    where ${fence(sql, claim)}`;
}

/** Hands the event back on shutdown without using an attempt. */
export async function releaseNoteEvent(sql: Sql, claim: NoteClaim) {
  await sql`
    update event set claimed_by = null, claim_expires_at = null,
      attempts = attempts - 1
    where ${fence(sql, claim)}`;
}
