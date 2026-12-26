import { describe, expect, it } from "vitest";
import { diffTooLarge, gitlabClient, parseRetryAfterMs } from "./gitlab.ts";

const chunk = new Uint8Array(1024 * 1024).fill(0x61);

/** A compare response of `total` bytes, produced only as it is read. */
function endlessDiff(total: number) {
  let produced = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (produced >= total) return controller.close();
      produced += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  return {
    produced: () => produced,
    fetch: (async () =>
      new Response(body, {
        headers: { "content-type": "application/json" },
      })) as typeof fetch,
  };
}

describe("compare", () => {
  it("refuses a 500 MB diff after reading little more than the ceiling", async () => {
    const response = endlessDiff(500 * 1024 * 1024);
    const client = gitlabClient("http://gitlab.invalid", "token", {
      fetch: response.fetch,
    });
    const compared = await client.compare(1, "a", "b", true, 4 * 1024 * 1024);
    expect(compared).toMatchObject({ ok: false, status: diffTooLarge });
    expect(response.produced()).toBeLessThanOrEqual(6 * 1024 * 1024);
  });

  it("reads a diff below the ceiling", async () => {
    const client = gitlabClient("http://gitlab.invalid", "token", {
      fetch: (async () =>
        Response.json({ diffs: [{ new_path: "a.ts" }] })) as typeof fetch,
    });
    expect(await client.compare(1, "a", "b", true, 1024)).toMatchObject({
      ok: true,
      value: { diffs: [{ new_path: "a.ts" }] },
    });
  });
});

describe("request", () => {
  const broken = (status: number) =>
    (async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new Error("connection reset"));
          },
        }),
        { status },
      )) as typeof fetch;

  it("returns a body that breaks off as a transient failure, not a throw", async () => {
    const client = gitlabClient("http://gitlab.invalid", "token", {
      fetch: broken(200),
    });
    expect(await client.mergeRequest(1, 2)).toMatchObject({
      ok: false,
      status: 0,
      error: expect.stringContaining("connection reset"),
    });
  });

  it("keeps the status of an error response whose body breaks off", async () => {
    const client = gitlabClient("http://gitlab.invalid", "token", {
      fetch: broken(404),
    });
    expect(await client.deleteHook(1, 2)).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it("parses Retry-After seconds and HTTP dates on error responses", async () => {
    expect(parseRetryAfterMs("45")).toBe(45_000);
    expect(parseRetryAfterMs("2147484")).toBe(2_147_484_000);
    expect(parseRetryAfterMs("999999999999999999")).toBeUndefined();
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(parseRetryAfterMs("Thu, 01 Jan 2026 00:01:30 GMT", now)).toBe(
      90_000,
    );
    expect(parseRetryAfterMs("not-a-date", now)).toBeUndefined();

    const client = gitlabClient("http://gitlab.invalid", "token", {
      fetch: (async () =>
        new Response("slow down", {
          status: 429,
          headers: { "retry-after": "12" },
        })) as typeof fetch,
    });
    expect(await client.mergeRequest(1, 2)).toMatchObject({
      ok: false,
      status: 429,
      retryAfterMs: 12_000,
    });
  });

  it("aborts stalled requests after timeoutMs", async () => {
    const client = gitlabClient("http://gitlab.invalid", "token", {
      timeoutMs: 30,
      fetch: (async (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason ?? new Error("aborted")),
          );
        })) as typeof fetch,
    });
    expect(await client.mergeRequest(1, 2)).toMatchObject({
      ok: false,
      status: 0,
    });
  });
});
