import { readFileSync } from "node:fs";
import {
  type BuiltInChecklistName,
  matchesReviewGlob,
  type RunSnapshot,
} from "@crunch-it/core";

type ChecklistSpec = {
  name: BuiltInChecklistName;
  globs?: readonly string[];
  /** Tested against added (`+`) lines of the reviewed diff. */
  diffPattern?: RegExp;
};

const specs: readonly ChecklistSpec[] = [
  {
    name: "security",
    globs: ["**/auth/**", "**/security/**"],
    diffPattern:
      /\b(SELECT|INSERT|UPDATE|DELETE|DROP|ALTER)\b|\b(exec|execSync|execFile|spawn|spawnSync|eval)\s*\(|innerHTML|dangerouslySetInnerHTML|\b(jwt|hmac|crypto|password|passwd|secret|token|cookie|authorization|bearer|oauth|symlink|realpath|chmod)\b/i,
  },
  {
    name: "database-migrations",
    globs: ["*.sql", "**/migrations/**", "**/drizzle/**", "**/prisma/**"],
  },
  {
    name: "api-contracts",
    globs: ["**/openapi*", "**/*.proto", "**/schema*.ts", "**/routes/**"],
    diffPattern:
      /\b(router|app)\.(get|post|put|patch|delete)\s*\(|z\.(object|strictObject)\s*\(|@(Controller|Get|Post|Put|Patch|Delete)\b/,
  },
  {
    name: "concurrency-and-state",
    diffPattern:
      /\bPromise\.(all|race|allSettled)\b|\b(transaction|advisory|mutex|semaphore|AbortController|setInterval|setTimeout)\b|\btx`|\bnew\s+(Map|Set)\s*\(/,
  },
  {
    name: "ci-and-docker",
    globs: [
      ".github/workflows/**",
      ".gitlab-ci.yml",
      "Dockerfile*",
      "compose*.yaml",
      "compose*.yml",
    ],
  },
  {
    name: "tests",
    globs: ["**/*.test.*", "**/*.spec.*", "**/*_test.*"],
  },
];

const cachedBodies = new Map<BuiltInChecklistName, string>();

function loadBody(name: BuiltInChecklistName): string {
  const existing = cachedBodies.get(name);
  if (existing !== undefined) return existing;
  const body = readFileSync(
    new URL(`./checklists/${name}.md`, import.meta.url),
    "utf8",
  ).trim();
  cachedBodies.set(name, body);
  return body;
}

function addedDiffLines(snapshot: RunSnapshot): string {
  return snapshot.diff
    .flatMap((file) =>
      file.patch
        .split("\n")
        .filter((line) => line.startsWith("+") && !line.startsWith("+++")),
    )
    .join("\n");
}

/**
 * Selects built-in checklists whose glob matches a touched file or whose
 * diffPattern matches an added line in `snapshot.diff`, excluding disabled ones.
 */
export function matchedChecklists(
  snapshot: RunSnapshot,
): { name: BuiltInChecklistName; body: string }[] {
  const disabled = new Set(snapshot.config.disabledChecklists);
  const paths = [
    ...new Set(
      snapshot.diff.flatMap((file) =>
        [file.oldPath, file.newPath].filter((p): p is string => p !== null),
      ),
    ),
  ];
  if (paths.length === 0) return [];
  const added = addedDiffLines(snapshot);
  return specs
    .filter((spec) => {
      if (disabled.has(spec.name)) return false;
      const globHit =
        spec.globs?.some((glob) =>
          paths.some((path) => matchesReviewGlob(path, glob)),
        ) ?? false;
      if (globHit) return true;
      return spec.diffPattern !== undefined && spec.diffPattern.test(added);
    })
    .map((spec) => ({ name: spec.name, body: loadBody(spec.name) }));
}

export function renderChecklists(snapshot: RunSnapshot): string {
  const matched = matchedChecklists(snapshot);
  if (matched.length === 0) return "";
  return [
    "Domain checklists matched by this diff:",
    ...matched.map((c) => `### ${c.name}\n${c.body}`),
  ].join("\n\n");
}
