import postgres from "postgres";

const staleAfterMs = 15 * 60 * 1000;

export async function dropStaleTestDatabases() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) return;
  const admin = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const rows = await admin<{ datname: string }[]>`
      select datname from pg_database where datname like 'test\_%'`;
    const cutoff = Date.now() - staleAfterMs;
    for (const { datname } of rows) {
      const created = Number(datname.split("_")[1]);
      const legacyName = !Number.isFinite(created);
      if (legacyName || created < cutoff) {
        await admin.unsafe(`drop database if exists ${datname} with (force)`);
      }
    }
  } finally {
    await admin.end();
  }
}

export default async function setup() {
  await dropStaleTestDatabases();
  return dropStaleTestDatabases;
}
