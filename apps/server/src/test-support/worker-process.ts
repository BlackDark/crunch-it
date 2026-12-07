import postgres from "postgres";
import { stopOnSignals } from "../roles.ts";
import { rowLiveState, startWorker } from "../scheduling/worker.ts";

const sql = postgres(process.env.DATABASE_URL ?? "", {
  max: 4,
  onnotice: () => {},
});
const worker = startWorker({
  sql,
  owner: "child",
  readLiveState: rowLiveState(sql),
  timing: { leaseMs: 2000, heartbeatMs: 300, marginMs: 800, pollMs: 50 },
  async execute(run, _lease, control) {
    console.log(`running ${run.id}`);
    await new Promise((resolve) =>
      control.signal.addEventListener("abort", resolve),
    );
    console.log(`stopped ${run.id}`);
    return { state: "failed", error: "stopped" };
  },
});
stopOnSignals([() => worker.stop(), () => sql.end()]);
