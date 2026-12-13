import { execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { extname, relative, resolve } from "node:path";
import { promisify } from "node:util";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

type AstGrepModule = typeof import("@ast-grep/napi");
let astGrepModule: Promise<AstGrepModule> | undefined;

/** Lazy-loads `@ast-grep/napi` so a native binding issue only affects `ast_search`. */
function loadAstGrep(): Promise<AstGrepModule> {
  astGrepModule ??= import("@ast-grep/napi");
  return astGrepModule;
}

const execFileAsync = promisify(execFile);

const maxFileBytes = 256 * 1024;
const maxFilesScanned = 500;
const maxOutputBytes = 16 * 1024;
const rgTimeoutMs = 10_000;
const maxScanMs = 15_000;

export const astLanguages = ["ts", "tsx", "js", "html", "css"] as const;
export type AstLanguage = (typeof astLanguages)[number];

type BuiltInLangKey = "TypeScript" | "Tsx" | "JavaScript" | "Html" | "Css";

const languageConfig: Record<
  AstLanguage,
  {
    langKey: BuiltInLangKey;
    extensions: readonly string[];
    globs: readonly string[];
  }
> = {
  ts: {
    langKey: "TypeScript",
    extensions: [".ts", ".mts", ".cts"],
    globs: ["*.ts", "*.mts", "*.cts"],
  },
  tsx: {
    langKey: "Tsx",
    extensions: [".tsx", ".jsx"],
    globs: ["*.tsx", "*.jsx"],
  },
  js: {
    langKey: "JavaScript",
    extensions: [".js", ".mjs", ".cjs", ".jsx"],
    globs: ["*.js", "*.mjs", "*.cjs", "*.jsx"],
  },
  html: {
    langKey: "Html",
    extensions: [".html", ".htm"],
    globs: ["*.html", "*.htm"],
  },
  css: {
    langKey: "Css",
    extensions: [".css"],
    globs: ["*.css"],
  },
};

const astSearchSchema = z.strictObject({
  pattern: z.string().trim().min(1).max(1000),
  language: z.enum(astLanguages),
  path: z.string().optional(),
  maxResults: z.number().int().min(1).max(50).optional(),
});

async function listCandidateFiles(
  targetPath: string,
  globs: readonly string[],
  signal?: AbortSignal,
): Promise<{ files: string[]; singleFile: boolean; truncated: boolean }> {
  const stat = await lstat(targetPath);
  if (stat.isFile())
    return { files: [targetPath], singleFile: true, truncated: false };
  if (!stat.isDirectory())
    return { files: [], singleFile: false, truncated: false };
  const args = [
    "--files",
    "--sort=path",
    "--no-ignore-dot",
    "--hidden",
    "-g",
    "!.git",
    ...globs.flatMap((g) => ["-g", g]),
    targetPath,
  ];
  try {
    const { stdout } = await execFileAsync("rg", args, {
      timeout: rgTimeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      signal,
    });
    return {
      files: stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== ""),
      singleFile: false,
      truncated: false,
    };
  } catch (error) {
    const err = error as { code?: number | string; stdout?: string };
    // rg exits 1 when no files match.
    if (err.code === 1)
      return { files: [], singleFile: false, truncated: false };
    if (err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      const partial = (err.stdout ?? "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "");
      return { files: partial, singleFile: false, truncated: true };
    }
    throw error;
  }
}

export async function runAstSearch(
  repoRoot: string,
  params: z.infer<typeof astSearchSchema>,
  signal?: AbortSignal,
): Promise<string> {
  const target = params.path ? resolve(repoRoot, params.path) : repoRoot;
  const relTarget = relative(repoRoot, target);
  if (relTarget.split(/[\\/]/).includes(".git")) {
    throw new Error("Path not allowed or not found: .git");
  }
  const spec = languageConfig[params.language];
  const limit = params.maxResults ?? 30;
  const deadline = Date.now() + maxScanMs;
  const listed = await listCandidateFiles(target, spec.globs, signal);
  if (listed.singleFile) {
    const ext = extname(listed.files[0] as string).toLowerCase();
    if (!spec.extensions.includes(ext)) {
      throw new Error(
        `"${params.path ?? target}" is not a ${params.language} file`,
      );
    }
  }
  const files = listed.files;
  const { Lang, parseAsync } = await loadAstGrep();

  const hits: string[] = [];
  let bytes = 0;
  let scanned = 0;
  let truncated = listed.truncated;

  for (const file of files) {
    if (signal?.aborted) throw new Error("aborted");
    if (Date.now() > deadline || scanned >= maxFilesScanned) {
      truncated = true;
      break;
    }
    const ext = extname(file).toLowerCase();
    if (!spec.extensions.includes(ext)) continue;
    scanned += 1;
    const stat = await lstat(file).catch(() => undefined);
    if (!stat?.isFile() || stat.size > maxFileBytes) continue;

    const content = await readFile(file, "utf8").catch(() => undefined);
    if (content === undefined) continue;
    const lang =
      params.language === "js" && ext === ".jsx"
        ? Lang.Tsx
        : Lang[spec.langKey];
    const root = (await parseAsync(lang, content)).root();
    const matches = root.findAll(params.pattern);
    const rel = relative(repoRoot, file);
    for (const match of matches) {
      const range = match.range();
      const start = range.start.line + 1;
      const end = range.end.line + 1;
      const snippet = match.text().replace(/\s+/g, " ").trim().slice(0, 180);
      const line = `${rel}:${start === end ? start : `${start}-${end}`}: ${snippet}`;
      const lineBytes = Buffer.byteLength(line, "utf8") + 1;
      if (hits.length >= limit || bytes + lineBytes > maxOutputBytes) {
        truncated = true;
        break;
      }
      hits.push(line);
      bytes += lineBytes;
    }
    if (truncated) break;
  }

  if (hits.length === 0) {
    return truncated
      ? "No AST matches found (scan was truncated before inspecting all files)."
      : "No AST matches found.";
  }
  if (truncated) hits.push(`… truncated (showing ${hits.length} matches).`);
  return hits.join("\n");
}

// biome-ignore lint/suspicious/noExplicitAny: matches pi ToolDefinition schema typing.
type AnyTool = ToolDefinition<any, any>;

export function createAstSearchToolDefinition(repoRoot: string): AnyTool {
  const description =
    "Search the repository structurally using an ast-grep pattern (for example `foo($A, $B)` or `return $X`). Supports built-in languages: ts, tsx, js, html, css. Faster and more accurate than grep for finding callers, imports, and syntax patterns.";
  return {
    name: "ast_search",
    label: "ast_search",
    description,
    promptSnippet: description,
    parameters: z.toJSONSchema(astSearchSchema, { io: "input" }),
    async execute(_id, params, signal) {
      const parsed = astSearchSchema.safeParse(params);
      if (!parsed.success) throw new Error(z.prettifyError(parsed.error));
      const output = await runAstSearch(repoRoot, parsed.data, signal);
      return {
        content: [{ type: "text" as const, text: output }],
        details: undefined,
      };
    },
  };
}
