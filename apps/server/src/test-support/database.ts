import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { onTestFinished } from "vitest";

function adminUrl() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url)
    throw new Error(
      "TEST_DATABASE_URL is not set; run tests through `mise run check`",
    );
  return url;
}

export async function createTestDatabase() {
  const name = `test_${Date.now()}_${randomBytes(6).toString("hex")}`;
  const admin = postgres(adminUrl(), { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);
  await admin.end();
  try {
    onTestFinished(async () => {
      const dropper = postgres(adminUrl(), { max: 1, onnotice: () => {} });
      await dropper.unsafe(`drop database if exists ${name} with (force)`);
      await dropper.end();
    });
  } catch {
    // outside a test: the stale sweep removes it
  }
  const url = new URL(adminUrl());
  url.pathname = `/${name}`;
  return url.toString();
}
