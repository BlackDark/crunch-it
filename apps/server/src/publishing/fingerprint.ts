import { createHash } from "node:crypto";
import type { Finding, Result } from "@crunch-it/core";
import type { MergeRequestTarget } from "./publish-review.ts";

export type FingerprintedFinding = Finding & {
  fingerprint: string;
  hunkHash: string;
};

const hunkContextLines = 3;

const normalise = (line: string) => line.trim().replace(/\s+/g, " ");
const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

function codeAnchor(finding: Finding, file: string[] | undefined) {
  const index = finding.startLine - 1;
  const line = file?.[index];
  if (file === undefined || line === undefined)
    return { anchor: `line ${finding.startLine}`, occurrence: 0 };
  const anchor = normalise(line);
  const occurrence = file
    .slice(0, index)
    .filter((other) => normalise(other) === anchor).length;
  return { anchor, occurrence };
}

/**
 * The fingerprint is the file, side, category, the normalised code of the
 * Finding's first line and how often that code occurs above it. The hunk hash
 * covers the Finding's lines with a few lines of context around them.
 */
export function fingerprint(
  finding: Finding,
  file: string[] | undefined,
): FingerprintedFinding {
  const { anchor, occurrence } = codeAnchor(finding, file);
  const hunk = (file ?? [])
    .slice(
      Math.max(0, finding.startLine - 1 - hunkContextLines),
      finding.endLine + hunkContextLines,
    )
    .map(normalise)
    .filter((line) => line !== "")
    .join("\n");
  return {
    ...finding,
    fingerprint: sha256(
      JSON.stringify([
        finding.path,
        finding.side,
        finding.category,
        anchor,
        occurrence,
      ]),
    ),
    hunkHash: sha256(hunk),
  };
}

/** Reads each file a Finding names from the side it names: the head or the merge request base. */
export async function fingerprintFindings(
  target: MergeRequestTarget,
  refs: { headSha: string; baseSha: string },
  findings: Finding[],
): Promise<Result<FingerprintedFinding[]>> {
  const files = new Map<string, string[] | undefined>();
  const result: FingerprintedFinding[] = [];
  for (const finding of findings) {
    const ref = finding.side === "new" ? refs.headSha : refs.baseSha;
    const key = `${ref}:${finding.path}`;
    if (!files.has(key)) {
      const read = await target.forge.fileRaw(
        target.projectId,
        finding.path,
        ref,
      );
      if (!read.ok && read.status !== 404)
        return { ok: false, error: read.error };
      files.set(key, read.ok ? read.value.split("\n") : undefined);
    }
    result.push(fingerprint(finding, files.get(key)));
  }
  return { ok: true, value: result };
}
