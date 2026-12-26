import { describe, expect, it } from "vitest";
import {
  effectiveWebTools,
  hostConfigSchema,
  parsePackageSource,
  profileSpecHash,
  profileSpecSchema,
  resolveReviewConfig,
  withoutPackage,
  withPackage,
} from "./index.ts";

const sha = "0123456789abcdef0123456789abcdef01234567";

describe("parsePackageSource", () => {
  it.each([
    ["npm:pi-web-access@0.48.0", { kind: "npm", name: "pi-web-access" }],
    ["npm:@scope/tools@1.2.3-beta.1", { kind: "npm", name: "@scope/tools" }],
    [
      `git:github.com/example/pi-tools@${sha}`,
      { kind: "git", name: "github.com/example/pi-tools", ref: sha },
    ],
    [
      `git:https://gitlab.example.com/group/tools.git@${sha}`,
      { kind: "git", name: "gitlab.example.com/group/tools" },
    ],
  ])("accepts the exact pin %s", (source, expected) => {
    expect(parsePackageSource(source)).toMatchObject({
      ok: true,
      value: { source, ...expected },
    });
  });

  it.each([
    ["npm:pi-web-access", "exact version"],
    ["npm:pi-web-access@^0.48.0", "exact version"],
    ["npm:pi-web-access@latest", "exact version"],
    ["git:github.com/example/pi-tools@v1.0.0", "40-character commit sha"],
    ["git:github.com/example/pi-tools@main", "40-character commit sha"],
    ["git:github.com/example/pi-tools", "40-character commit sha"],
    ["./local-package", "npm: or git:"],
  ])("refuses %s", (source, error) => {
    const parsed = parsePackageSource(source);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toContain(error);
  });
});

describe("profile spec edits", () => {
  const base = { packages: ["npm:a@1.0.0", `git:github.com/x/y@${sha}`] };

  it("adds a package, and replaces the pin of one with the same name", () => {
    const added = withPackage(base, "npm:b@2.0.0");
    expect(added).toMatchObject({
      ok: true,
      value: { packages: [...base.packages, "npm:b@2.0.0"] },
    });
    expect(withPackage(base, "npm:a@1.1.0")).toMatchObject({
      ok: true,
      value: { packages: ["npm:a@1.1.0", base.packages[1]] },
    });
  });

  it("removes a package by name and refuses an unknown one", () => {
    expect(withoutPackage(base, "github.com/x/y")).toMatchObject({
      ok: true,
      value: { packages: ["npm:a@1.0.0"] },
    });
    expect(withoutPackage(base, "c").ok).toBe(false);
  });

  it("hashes the content, whatever the package order", () => {
    const reordered = { packages: [...base.packages].reverse() };
    expect(profileSpecHash(base)).toBe(profileSpecHash(reordered));
    expect(profileSpecHash(base)).not.toBe(
      profileSpecHash({ ...base, agentsMd: "Be brief." }),
    );
  });

  it.each(["settings.json", "models.json", "auth.json"])(
    "refuses reserved engine agentFile %s",
    (name) => {
      const parsed = profileSpecSchema.safeParse({
        agentFiles: { [name]: "{}" },
      });
      expect(parsed.success).toBe(false);
    },
  );
});

describe("effectiveWebTools", () => {
  const host = (input: object) =>
    hostConfigSchema.parse({
      command: "runner",
      runnerSocket: "/ipc/runner.sock",
      ...input,
    });
  const config = (enabled: boolean) =>
    resolveReviewConfig([{ web: { enabled } }]).config;

  it("is empty by default", () => {
    expect(effectiveWebTools(resolveReviewConfig([]).config, host({}))).toEqual(
      [],
    );
  });

  it("needs both web.enabled and the host's permission", () => {
    expect(effectiveWebTools(config(true), host({}))).toEqual([]);
    expect(
      effectiveWebTools(config(false), host({ webAllowed: true })),
    ).toEqual([]);
    expect(effectiveWebTools(config(true), host({ webAllowed: true }))).toEqual(
      ["web_search"],
    );
  });

  it("uses the host's tool list", () => {
    expect(
      effectiveWebTools(
        config(true),
        host({ webAllowed: true, webTools: ["web_search", "fetch_content"] }),
      ),
    ).toEqual(["web_search", "fetch_content"]);
  });
});
