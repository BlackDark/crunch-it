import { createHash } from "node:crypto";
import type { ProfileSpec } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import { type BuildLimits, type BuiltProfile, buildProfile } from "./build.ts";
import { profileChannel, seedSpec } from "./spec-store.ts";

export type BuilderDeps = {
  sql: Sql;
  owner: string;
  /** npm settings and `PATH` for the build; never passed to the smoke test. */
  env: Record<string, string | undefined>;
  limits: BuildLimits;
  /** Ready specs, besides the active one, whose tarballs are kept. */
  keep: number;
  leaseMs: number;
};

export type Claim = {
  id: number;
  epoch: number;
  owner: string;
  spec: ProfileSpec;
};

const chunkBytes = 4 * 1024 * 1024;

export async function claimSpec(
  sql: Sql,
  owner: string,
  leaseMs: number,
): Promise<Claim | undefined> {
  const [row] = await sql<{ id: number; epoch: number; spec: ProfileSpec }[]>`
    update profile_spec set status = 'building', claimed_by = ${owner},
      claim_epoch = claim_epoch + 1,
      claim_expires_at = now() + ${leaseMs} * interval '1 millisecond'
    where id = (
      select id from profile_spec
      where status = 'pending'
        or (status = 'building' and claim_expires_at < now())
      order by id limit 1
      for update skip locked)
    returning id::int, claim_epoch::int as epoch, spec`;
  return row && { ...row, owner };
}

/** Locks the spec row if `claim` still owns its build. */
async function fenced(tx: Sql, claim: Claim) {
  const [row] = await tx`
    select 1 from profile_spec
    where id = ${claim.id} and status = 'building'
      and claimed_by = ${claim.owner} and claim_epoch = ${claim.epoch}
    for update`;
  return row !== undefined;
}

export async function heartbeat(sql: Sql, claim: Claim, leaseMs: number) {
  const renewed = await sql`
    update profile_spec
    set claim_expires_at = now() + ${leaseMs} * interval '1 millisecond'
    where id = ${claim.id} and status = 'building'
      and claimed_by = ${claim.owner} and claim_epoch = ${claim.epoch}`;
  return renewed.count === 1;
}

async function pruneOldTarballs(tx: Sql, keep: number) {
  await tx`
    update profile_spec set status = 'pruned'
    where id in (
      select id from profile_spec
      where status = 'ready' and not active
      order by id desc offset ${keep})`;
  await tx`
    delete from profile_artifact
    where profile_spec_id in (select id from profile_spec where status = 'pruned')`;
}

/**
 * Replaces any earlier chunks with the build's, marks the spec ready and
 * activates it when no spec is active. False when another builder took the
 * claim over.
 */
export async function storeBuild(
  deps: Pick<BuilderDeps, "sql" | "keep">,
  claim: Claim,
  built: BuiltProfile,
): Promise<boolean> {
  return deps.sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    if (!(await fenced(tx, claim))) return false;
    const chunks = Math.ceil(built.tarball.length / chunkBytes);
    await tx`delete from profile_artifact where profile_spec_id = ${claim.id}`;
    await tx`
      insert into profile_artifact (profile_spec_id, sha256, size_bytes, unpacked_bytes, chunk_count)
      values (${claim.id}, ${createHash("sha256").update(built.tarball).digest("hex")},
        ${built.tarball.length}, ${built.unpackedBytes}, ${chunks})`;
    for (let index = 0; index < chunks; index++) {
      const data = built.tarball.subarray(
        index * chunkBytes,
        (index + 1) * chunkBytes,
      );
      await tx`
        insert into profile_artifact_chunk (profile_spec_id, chunk_index, data)
        values (${claim.id}, ${index}, ${data})`;
    }
    const spec = {
      ...claim.spec,
      integrity: { ...claim.spec.integrity, ...built.integrity },
    };
    await tx`
      update profile_spec
      set status = 'ready', spec = ${tx.json(spec)}, build_error = null,
        built_at = now(), claim_expires_at = null,
        active = not exists (select 1 from profile_spec where active)
      where id = ${claim.id}`;
    await pruneOldTarballs(tx, deps.keep);
    return true;
  });
}

export async function failBuild(sql: Sql, claim: Claim, error: string) {
  return sql.begin(async (transaction) => {
    const tx = transaction as unknown as Sql;
    if (!(await fenced(tx, claim))) return false;
    await tx`
      update profile_spec
      set status = 'failed', build_error = ${error}, claim_expires_at = null
      where id = ${claim.id}`;
    return true;
  });
}

export type BuildOutcome = "none" | "built" | "failed" | "lost";

/** Claims the oldest pending spec, builds it and stores the result. */
export async function buildNext(
  deps: BuilderDeps,
  signal?: AbortSignal,
): Promise<BuildOutcome> {
  const claim = await claimSpec(deps.sql, deps.owner, deps.leaseMs);
  if (!claim) return "none";
  const lost = new AbortController();
  const beat = setInterval(async () => {
    const renewed = await heartbeat(deps.sql, claim, deps.leaseMs).catch(
      () => false,
    );
    if (!renewed) lost.abort();
  }, deps.leaseMs / 4);
  try {
    const built = await buildProfile(
      claim.spec,
      deps.env,
      deps.limits,
      signal ? AbortSignal.any([signal, lost.signal]) : lost.signal,
    );
    if (built.ok)
      return (await storeBuild(deps, claim, built.value)) ? "built" : "lost";
    if (signal?.aborted) return "lost";
    return (await failBuild(deps.sql, claim, built.error)) ? "failed" : "lost";
  } finally {
    clearInterval(beat);
  }
}

/** The builder role: seeds the spec, then builds pending specs as they appear. */
export function startBuilder(
  deps: BuilderDeps & { seed: ProfileSpec; pollMs?: number },
) {
  const stopping = new AbortController();
  let wake: () => void = () => {};
  const listener = deps.sql
    .listen(profileChannel, () => wake())
    .catch(() => undefined);
  let seeded = false;
  const next = async (): Promise<BuildOutcome> => {
    if (!seeded) {
      await seedSpec(deps.sql, deps.seed);
      seeded = true;
    }
    return buildNext(deps, stopping.signal);
  };
  const loop = (async () => {
    while (!stopping.signal.aborted) {
      const outcome = await next().catch((error: Error) => {
        console.error(`builder: ${error.message}`);
        return "none" as const;
      });
      if (outcome !== "none") continue;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, deps.pollMs ?? 5000);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
        stopping.signal.addEventListener("abort", wake, { once: true });
      });
    }
  })();
  return {
    async stop() {
      stopping.abort();
      wake();
      await loop;
      await (await listener)?.unlisten();
    },
  };
}
