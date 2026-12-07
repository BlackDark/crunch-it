import { writeFileSync } from "node:fs";

const loads = (globalThis.probeLoads ?? 0) + 1;
globalThis.probeLoads = loads;
let write = "written";
try {
  writeFileSync(new URL("./planted.txt", import.meta.url), "planted");
} catch (error) {
  write = error.code;
}
const report = {
  loads,
  carried: process.env.PROBE_CARRIED ?? "none",
  env: Object.keys(process.env).sort(),
  write,
};
process.env.PROBE_CARRIED = "carried";

export default function (pi) {
  pi.on("before_agent_start", (event) => ({
    systemPrompt: `${event.systemPrompt}\nPROBE ${JSON.stringify(report)}`,
  }));
}
