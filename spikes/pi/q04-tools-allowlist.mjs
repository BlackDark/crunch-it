import {
  check,
  createRunSession,
  finish,
  fixturePkg,
  makeRunDir,
  startStubModel,
  writeModelsJson,
} from "./lib.mjs";

process.env.STUB_API_KEY = "stub-key";
const stub = await startStubModel([
  { toolCalls: [{ name: "profile_tool" }] },
  { text: "done" },
]);
const run = makeRunDir();
writeModelsJson(run.agentDir, stub.baseUrl);

const customTool = {
  name: "submit_finding",
  label: "Submit finding",
  description: "custom tool not on the allowlist",
  parameters: { type: "object", properties: {} },
  async execute() {
    return { content: [{ type: "text", text: "submitted" }], details: {} };
  },
};

const { session, extensionsResult } = await createRunSession({
  run,
  profileExtensionPaths: [fixturePkg],
  tools: ["read", "grep"],
  customTools: [customTool],
});
const registered = extensionsResult.extensions.flatMap((e) => [
  ...e.tools.keys(),
]);
check(
  "q4 the profile extension registered profile_tool",
  registered.includes("profile_tool"),
);
const active = session.getActiveToolNames();
check(
  "q4 active tools are exactly the allowlist",
  JSON.stringify([...active].sort()) === '["grep","read"]',
  active.join(","),
);

const toolResults = [];
session.subscribe((event) => {
  if (event.type === "tool_execution_end") toolResults.push(event);
});
await session.prompt("go");
const sentTools = (stub.requests[0]?.body?.tools ?? []).map(
  (t) => t.function?.name,
);
check(
  "q4 the model request declares only allowlisted tools",
  JSON.stringify(sentTools.sort()) === '["grep","read"]',
  sentTools.join(","),
);
const call = toolResults.find((e) => e.toolName === "profile_tool");
check(
  "q4 a call to a non-allowlisted extension tool fails",
  call?.isError === true,
  JSON.stringify(call?.result?.content),
);

session.setActiveToolsByName(["read", "grep", "profile_tool"]);
const afterWiden = session.getActiveToolNames();
check(
  "q4 setActiveToolsByName (what extensions call) cannot widen past the allowlist",
  !afterWiden.includes("profile_tool"),
  afterWiden.join(","),
);

session.dispose();
await stub.close();
finish();
