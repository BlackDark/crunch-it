import { describe, expect, it } from "vitest";
import { diffTooLarge, gitlabClient } from "./gitlab.ts";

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
});
