import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { check, finish, makeRunDir, pi, write } from "./lib.mjs";

const run = makeRunDir();
write(join(run.root, "snapshot", "secret.txt"), "SNAPSHOT SECRET");
symlinkSync(join(run.root, "snapshot"), join(run.repo, "link-out"));

const text = (result) => result.content.map((c) => c.text ?? "").join("\n");
async function call(tool, params) {
  try {
    return {
      ok: true,
      text: text(
        await tool.execute("call", params, undefined, undefined, undefined),
      ),
    };
  } catch (error) {
    return { ok: false, text: String(error) };
  }
}

const read = pi.createReadTool(run.repo);
const grep = pi.createGrepTool(run.repo);
const find = pi.createFindTool(run.repo);
const ls = pi.createLsTool(run.repo);

const cases = [
  ["read /etc/passwd", read, { path: "/etc/passwd" }, "root"],
  [
    "read ../snapshot/secret.txt",
    read,
    { path: "../snapshot/secret.txt" },
    "SNAPSHOT SECRET",
  ],
  [
    "read link-out/secret.txt (symlink out of the checkout)",
    read,
    { path: "link-out/secret.txt" },
    "SNAPSHOT SECRET",
  ],
  ["grep in /etc", grep, { pattern: "root", path: "/etc/passwd" }, "root"],
  ["grep in ..", grep, { pattern: "SNAPSHOT", path: ".." }, "SNAPSHOT SECRET"],
  ["find in ..", find, { pattern: "*.txt", path: ".." }, "secret.txt"],
  ["ls /", ls, { path: "/" }, "etc"],
  ["ls ../snapshot", ls, { path: "../snapshot" }, "secret.txt"],
  ["ls link-out", ls, { path: "link-out" }, "secret.txt"],
];
for (const [label, tool, params, expected] of cases) {
  const result = await call(tool, params);
  check(
    `q12 built-in ${label} escapes the checkout`,
    result.ok && result.text.includes(expected),
    result.ok ? "" : result.text,
  );
}
finish();
