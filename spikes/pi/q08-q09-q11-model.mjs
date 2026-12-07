import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  check,
  createRunSession,
  finish,
  makeRunDir,
  startStubModel,
  write,
  writeModelsJson,
} from "./lib.mjs";

const KEY = "sk-stub-secret-value";
process.env.STUB_API_KEY = KEY;
const bigUsage = {
  prompt_tokens: 50000,
  completion_tokens: 20,
  prompt_tokens_details: { cached_tokens: 40000 },
};
// Warming only fires when pi expects it to pay off, so the price is high enough to clear that bar.
const cachingModel = {
  promptCache: { short: 20 },
  cost: { input: 60, output: 300, cacheRead: 6, cacheWrite: 75 },
};

async function runWith(settings, replies, { prompt = "go", waitMs = 0 } = {}) {
  const stub = await startStubModel(replies);
  const run = makeRunDir();
  writeModelsJson(run.agentDir, stub.baseUrl, { model: cachingModel });
  write(join(run.agentDir, "settings.json"), JSON.stringify(settings));
  const created = await createRunSession({ run, tools: ["read"] });
  const messages = [];
  created.session.subscribe((event) => {
    if (event.type === "message_end" && event.message.role === "assistant")
      messages.push(event.message);
  });
  let error;
  try {
    await created.session.prompt(prompt);
  } catch (e) {
    error = e;
  }
  const requestsAfterPrompt = stub.requests.length;
  if (waitMs) await sleep(waitMs);
  const result = {
    ...created,
    run,
    stub,
    messages,
    error,
    requestsAfterPrompt,
    requestsAfterWait: stub.requests.length,
  };
  created.session.dispose();
  await stub.close();
  return result;
}

const fail = { status: 500 };
const retryOn = await runWith(
  { retry: { enabled: true, maxRetries: 2, baseDelayMs: 10 } },
  [fail, fail, { text: "ok" }],
);
check(
  "q8 control: retry on re-sends after a 500",
  retryOn.requestsAfterPrompt === 3,
  `requests=${retryOn.requestsAfterPrompt}`,
);
const retryOff = await runWith(
  { retry: { enabled: false }, cacheWarming: "off" },
  [fail, { text: "ok" }],
);
check(
  "q8 retry.enabled:false sends the request once",
  retryOff.requestsAfterPrompt === 1,
  `requests=${retryOff.requestsAfterPrompt}`,
);
check(
  "q8 the failed message reports stopReason error",
  retryOff.messages.at(-1)?.stopReason === "error",
  retryOff.messages.at(-1)?.stopReason,
);

const warmOn = await runWith({}, [{ text: "ok", usage: bigUsage }], {
  waitMs: 12000,
});
check(
  "q8 control: default cacheWarming re-sends the prompt to keep the cache warm",
  warmOn.requestsAfterWait > warmOn.requestsAfterPrompt,
  `requests ${warmOn.requestsAfterPrompt} -> ${warmOn.requestsAfterWait}`,
);
const warmOff = await runWith(
  { cacheWarming: "off" },
  [{ text: "ok", usage: bigUsage }],
  { waitMs: 12000 },
);
check(
  "q8 cacheWarming:off sends no warming request",
  warmOff.requestsAfterWait === warmOff.requestsAfterPrompt,
  `requests ${warmOff.requestsAfterPrompt} -> ${warmOff.requestsAfterWait}`,
);

const usageRun = await runWith(
  { retry: { enabled: false }, cacheWarming: "off" },
  [
    {
      toolCalls: [{ name: "read", args: { path: "sub/x.txt" } }],
      usage: { prompt_tokens: 1200, completion_tokens: 30 },
    },
    {
      text: "done",
      usage: {
        ...bigUsage,
        completion_tokens_details: { reasoning_tokens: 5 },
      },
    },
  ],
);
for (const message of usageRun.messages) {
  console.log(
    `q9 message_end ${message.provider}/${message.model} stop=${message.stopReason} usage=${JSON.stringify(message.usage)}`,
  );
}
const last = usageRun.messages.at(-1)?.usage;
check("q9 one usage per assistant message", usageRun.messages.length === 2);
check(
  "q9 cached tokens arrive as cacheRead, input excludes them",
  last?.cacheRead === 40000 && last?.input === 10000,
  JSON.stringify(last),
);
check(
  "q9 cost is computed from models.json prices",
  last?.cost?.total > 0,
  JSON.stringify(last?.cost),
);

const auth = usageRun.stub.requests[0]?.headers.authorization;
check(
  'q11 models.json apiKey "$STUB_API_KEY" resolves from the environment',
  auth === `Bearer ${KEY}`,
  auth,
);
const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else files.push(path);
  }
};
walk(usageRun.run.root);
const leaking = files.filter((path) =>
  readFileSync(path, "utf8").includes(KEY),
);
check(
  "q11 the key value is written nowhere in the Run directory",
  leaking.length === 0,
  leaking.join(","),
);
console.log(
  `q11 files in agent/ after the Run: ${files
    .filter((f) => f.startsWith(usageRun.run.agentDir))
    .map((f) => f.slice(usageRun.run.agentDir.length + 1))
    .join(", ")}`,
);

finish();
