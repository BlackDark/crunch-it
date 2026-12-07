import postgres from "postgres";
import { createProfileStore } from "../profile/profile-store.ts";

/** A worker that only unpacks the active profile, for a test to kill midway. */
const [dir = ""] = process.argv.slice(2);
const sql = postgres(process.env.DATABASE_URL ?? "", { max: 1 });
const store = createProfileStore({
  sql,
  dir,
  limits: { maxTarballBytes: 1024 ** 3, maxUnpackedBytes: 1024 ** 3 },
});
const acquired = await store.acquire();
console.log(JSON.stringify(acquired));
await sql.end();
