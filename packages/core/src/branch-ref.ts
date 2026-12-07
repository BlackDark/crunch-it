import type { Result } from "./result.ts";

const forbiddenCharacters = new Set(" ~^:?*[\\");
const isForbidden = (character: string) => {
  const code = character.charCodeAt(0);
  return code < 0x20 || code === 0x7f || forbiddenCharacters.has(character);
};

function brokenRule(name: string): string | undefined {
  if (name === "") return "is empty";
  if (name.startsWith("-")) return "starts with -";
  if (name.startsWith("refs/")) return "starts with refs/";
  if (name === "HEAD" || name === "@") return "is reserved";
  if ([...name].some(isForbidden)) return "contains a forbidden character";
  if (name.includes("..")) return "contains ..";
  if (name.includes("@{")) return "contains @{";
  if (name.endsWith(".")) return "ends with .";
  for (const component of name.split("/")) {
    if (component === "") return "has an empty path component";
    if (component.startsWith(".")) return "has a component starting with .";
    if (component.endsWith(".lock")) return "has a component ending in .lock";
  }
  return undefined;
}

export function branchRef(name: string): Result<string> {
  const rule = brokenRule(name);
  return rule === undefined
    ? { ok: true, value: `refs/heads/${name}` }
    : { ok: false, error: `branch name ${JSON.stringify(name)} ${rule}` };
}
