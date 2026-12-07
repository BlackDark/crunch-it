const loads = (globalThis.probeLoads ?? 0) + 1;
globalThis.probeLoads = loads;
const report = {
  loads,
  carried: process.env.PROBE_CARRIED ?? "none",
  env: Object.keys(process.env).sort(),
};
process.env.PROBE_CARRIED = "carried";

export default function (pi) {
  pi.on("before_agent_start", (event) => ({
    systemPrompt: `${event.systemPrompt}\nPROBE ${JSON.stringify(report)}`,
  }));
}
