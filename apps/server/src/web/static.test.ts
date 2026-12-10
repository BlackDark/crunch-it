import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { webStatic } from "./static.ts";

async function builtApp() {
  const dir = await mkdtemp(join(tmpdir(), "crunch-web-"));
  await mkdir(join(dir, "assets"));
  await writeFile(join(dir, "index.html"), "<!doctype html><title>app</title>");
  await writeFile(join(dir, "assets", "app-abc123.js"), "console.log(1)");
  await writeFile(join(dir, "favicon.svg"), "<svg/>");
  return webStatic(dir);
}

describe("web static files", () => {
  it("caches hashed assets for good and index.html never", async () => {
    const app = await builtApp();
    const asset = await app.request("/assets/app-abc123.js");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    const index = await app.request("/");
    expect(await index.text()).toContain("<title>app</title>");
    expect(index.headers.get("cache-control")).toBe("no-cache");
  });

  it("serves index.html for the app's own routes", async () => {
    const app = await builtApp();
    const route = await app.request("/learnings/12");
    expect(route.status).toBe(200);
    expect(route.headers.get("content-type")).toContain("text/html");
    expect(await route.text()).toContain("<title>app</title>");
    expect((await app.request("/favicon.svg")).status).toBe(200);
  });

  it("leaves /api to the API and missing assets as 404", async () => {
    const app = await builtApp();
    expect((await app.request("/api/nothing")).status).toBe(404);
    expect((await app.request("/assets/gone.js")).status).toBe(404);
  });
});
