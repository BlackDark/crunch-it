import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const mainPath = fileURLToPath(new URL("../main.ts", import.meta.url));

export type CliResult = { code: number | null; stdout: string; stderr: string };

export function cliEnv(env: Record<string, string>) {
  return { PATH: process.env.PATH ?? "", ...env };
}

export function runCli(
  args: string[],
  env: Record<string, string>,
): Promise<CliResult> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [mainPath, ...args],
      { env: cliEnv(env), timeout: 20_000 },
      (error, stdout, stderr) => {
        const code = error
          ? typeof error.code === "number"
            ? error.code
            : null
          : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

export function startScript(
  path: string,
  args: string[],
  env: Record<string, string>,
) {
  return spawn(process.execPath, [path, ...args], {
    env: cliEnv(env),
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function startCli(args: string[], env: Record<string, string>) {
  return startScript(mainPath, args, env);
}
