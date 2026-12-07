import { readFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import type { EngineModel, ModelRole, Result } from "@crunch-it/core";
import { parse } from "yaml";
import { z } from "zod";

const usage = z.looseObject({
  prompt_tokens: z.number().int().nonnegative(),
  completion_tokens: z.number().int().nonnegative(),
});

const reply = z.union([
  z.strictObject({
    text: z.string(),
    usage: usage.optional(),
    delayMs: z.number().int().nonnegative().optional(),
  }),
  z.strictObject({
    toolCalls: z
      .array(
        z.strictObject({
          name: z.string().min(1),
          args: z.record(z.string(), z.unknown()).default({}),
        }),
      )
      .min(1),
    usage: usage.optional(),
    delayMs: z.number().int().nonnegative().optional(),
  }),
  z.strictObject({
    status: z.number().int().min(400).max(599),
    delayMs: z.number().int().nonnegative().optional(),
  }),
]);

export const scenarioSchema = z.strictObject({
  /** Model replies in request order, across the review and summary roles. */
  replies: z.array(reply),
});
export type Scenario = z.input<typeof scenarioSchema>;
type ScenarioReply = z.infer<typeof reply>;

export const scenarioKeyEnv = "CRUNCH_IT_SCENARIO_KEY";

export async function loadScenario(path: string): Promise<Result<Scenario>> {
  try {
    const parsed = scenarioSchema.safeParse(
      parse(await readFile(path, "utf8")),
    );
    return parsed.success
      ? { ok: true, value: parsed.data }
      : { ok: false, error: `scenario ${path}: ${parsed.error.message}` };
  } catch (error) {
    return {
      ok: false,
      error: `scenario ${path}: ${(error as Error).message}`,
    };
  }
}

type Chunk = Record<string, unknown>;

function chunksFor(reply: ScenarioReply, id: string, model: string): Chunk[] {
  if ("status" in reply) return [];
  const base = { id, object: "chat.completion.chunk", created: 0, model };
  const choice = (delta: object, finishReason: string | null) => ({
    ...base,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  });
  const body =
    "toolCalls" in reply
      ? [
          ...reply.toolCalls.map((call, index) =>
            choice(
              {
                tool_calls: [
                  {
                    index,
                    id: `${id}_${index}`,
                    type: "function",
                    function: {
                      name: call.name,
                      arguments: JSON.stringify(call.args),
                    },
                  },
                ],
              },
              null,
            ),
          ),
          choice({}, "tool_calls"),
        ]
      : [
          choice({ role: "assistant", content: reply.text }, null),
          choice({}, "stop"),
        ];
  return [
    ...body,
    {
      ...base,
      choices: [],
      usage: reply.usage ?? { prompt_tokens: 10, completion_tokens: 2 },
    },
  ];
}

export type ScenarioRequest = {
  model: string;
  body: unknown;
  /** The client hung up before the reply was complete. */
  closed: boolean;
};

/**
 * An OpenAI-compatible chat completions endpoint that replays a scenario, so a
 * Run is deterministic and free. Host-only: Runs against it are simulated.
 */
/** `listen` and `advertise` let a runner container reach a model on the host. */
export type ScenarioModelAddress = { listen: string; advertise: string };

export async function startScenarioModel(
  scenario: Scenario,
  address: ScenarioModelAddress = {
    listen: "127.0.0.1",
    advertise: "127.0.0.1",
  },
) {
  const queue = [...scenarioSchema.parse(scenario).replies];
  const requests: ScenarioRequest[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const model = String(body.model ?? "");
    const request: ScenarioRequest = { model, body, closed: false };
    requests.push(request);
    const hangUp = new AbortController();
    res.on("close", () => {
      if (res.writableFinished) return;
      request.closed = true;
      hangUp.abort();
    });
    const next = queue.shift();
    if (next?.delayMs)
      await sleep(next.delayMs, undefined, { signal: hangUp.signal }).catch(
        () => {},
      );
    if (request.closed) return;
    if (next === undefined || "status" in next) {
      res.writeHead(next?.status ?? 500, {
        "content-type": "application/json",
      });
      res.end(
        JSON.stringify({
          error: {
            message: next ? "scenario failure" : "scenario has no reply left",
            type: "server_error",
          },
        }),
      );
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const chunk of chunksFor(next, `chatcmpl-${requests.length}`, model)) {
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) =>
    server.listen(0, address.listen, () => resolve()),
  );
  const baseUrl = `http://${address.advertise}:${(server.address() as AddressInfo).port}/v1`;
  const model = (role: ModelRole | "fallback"): EngineModel => ({
    baseUrl,
    model: `scenario-${role}`,
    apiKeyEnv: scenarioKeyEnv,
  });
  return {
    baseUrl,
    requests,
    models: { review: model("review"), summary: model("summary") },
    fallback: model("fallback"),
    env: { [scenarioKeyEnv]: "scenario" } as Record<string, string>,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export type ScenarioModel = Awaited<ReturnType<typeof startScenarioModel>>;
