import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

export type ReceivedWebhook = {
  path: string;
  headers: Record<string, string>;
  body: string;
};

function flatHeaders(headers: IncomingHttpHeaders) {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      Array.isArray(value) ? value.join(", ") : (value ?? ""),
    ]),
  );
}

export async function startWebhookReceiver() {
  const received: ReceivedWebhook[] = [];
  const waiters: (() => void)[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({
        path: request.url ?? "",
        headers: flatHeaders(request.headers),
        body: Buffer.concat(chunks).toString("utf8"),
      });
      for (const wake of waiters.splice(0)) wake();
      response.end();
    });
  });
  // GitLab reaches the host through host.docker.internal, which is not loopback on Linux.
  await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    publicUrl: `http://host.docker.internal:${port}`,
    received,
    async next(path: string, timeoutMs = 60_000): Promise<ReceivedWebhook> {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const index = received.findIndex((hook) => hook.path === path);
        if (index >= 0) return received.splice(index, 1)[0] as ReceivedWebhook;
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error(`no webhook on ${path}`);
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
          setTimeout(resolve, remaining);
        });
      }
    },
    /** Drops deliveries on `path` once none arrived for `quietMs`, such as a late event of the merge request's creation. */
    async drain(path: string, quietMs = 2000) {
      let count = -1;
      while (count !== received.length) {
        count = received.length;
        await new Promise((resolve) => setTimeout(resolve, quietMs));
      }
      for (let i = received.length - 1; i >= 0; i--)
        if (received[i]?.path === path) received.splice(i, 1);
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
