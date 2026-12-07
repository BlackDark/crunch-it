import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export type FixturePackage = {
  name: string;
  version: string;
  /** File path inside the package to content; `package.json` is generated. */
  files: Record<string, string>;
  scripts?: Record<string, string>;
};

/** A pi package whose extension registers `tool` and fails to load where a build smoke test must not see `DATABASE_URL`. */
export function extensionPackage(
  name: string,
  version: string,
  tool: string,
  extra: Partial<FixturePackage> = {},
): FixturePackage {
  return {
    name,
    version,
    files: {
      "extension.js": [
        "export default function (pi) {",
        '  if (process.env.DATABASE_URL) throw new Error("DATABASE_URL is visible");',
        '  if (process.env.PI_OFFLINE !== "1") throw new Error("PI_OFFLINE is not set");',
        "  pi.registerTool({",
        `    name: ${JSON.stringify(tool)}, label: "fixture", description: "Fixture tool",`,
        '    parameters: { type: "object", properties: {} },',
        `    async execute() { return { content: [{ type: "text", text: ${JSON.stringify(`${tool} ran`)} }], details: {} }; },`,
        "  });",
        "}",
      ].join("\n"),
      ...extra.files,
    },
    scripts: extra.scripts,
  };
}

function pack(pkg: FixturePackage) {
  const root = mkdtempSync(join(tmpdir(), "fixture-pkg-"));
  const files = {
    ...pkg.files,
    "package.json": JSON.stringify({
      name: pkg.name,
      version: pkg.version,
      type: "module",
      keywords: ["pi-package"],
      scripts: pkg.scripts,
      pi: {
        extensions: ["./extension.js"],
        ...(Object.keys(pkg.files).some((path) =>
          path.startsWith("skills/"),
        ) && {
          skills: ["./skills"],
        }),
      },
    }),
  };
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, "package", path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  const tarball = join(root, "package.tgz");
  execFileSync("tar", ["-czf", tarball, "-C", root, "package"]);
  return readFileSync(tarball);
}

/** An npm registry serving fixture packages; `publish` replaces a version's tarball, as a tampering registry would. */
export async function startNpmRegistry(packages: FixturePackage[]) {
  const tarballs = new Map<string, { pkg: FixturePackage; data: Buffer }>();
  const publish = (pkg: FixturePackage) =>
    tarballs.set(`${pkg.name}@${pkg.version}`, { pkg, data: pack(pkg) });
  for (const pkg of packages) publish(pkg);

  const server = createServer((req, res) => {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const url = decodeURIComponent(req.url ?? "");
    const tarball = url.match(/^\/-\/(.+)\.tgz$/);
    if (tarball?.[1] && tarballs.has(tarball[1])) {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(tarballs.get(tarball[1])?.data);
      return;
    }
    const versions = [...tarballs.values()].filter(
      ({ pkg }) => `/${pkg.name}` === url,
    );
    if (versions.length === 0) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
      return;
    }
    const manifest = {
      name: versions[0]?.pkg.name,
      "dist-tags": { latest: versions.at(-1)?.pkg.version },
      versions: Object.fromEntries(
        versions.map(({ pkg, data }) => [
          pkg.version,
          {
            name: pkg.name,
            version: pkg.version,
            scripts: pkg.scripts,
            _id: `${pkg.name}@${pkg.version}`,
            dist: {
              tarball: `${origin}/-/${encodeURIComponent(`${pkg.name}@${pkg.version}`)}.tgz`,
              integrity: integrityOf(data),
              shasum: createHash("sha1").update(data).digest("hex"),
            },
          },
        ]),
      ),
    };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(manifest));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/`,
    publish,
    integrity: (pin: string) => {
      const entry = tarballs.get(pin);
      return entry ? integrityOf(entry.data) : undefined;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const integrityOf = (data: Buffer) =>
  `sha512-${createHash("sha512").update(data).digest("base64")}`;
