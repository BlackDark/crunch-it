import type { Learning, Project } from "./api.ts";

/** Where a Learning lives: its Project's path, or its group's. */
export const ownerOf = (learning: Learning) =>
  learning.project?.path ?? learning.groupPath ?? "";

/**
 * The Learnings that reach the chosen Project, its own and those of the
 * groups above it, and that match the search text. A Project the user can no
 * longer see filters nothing.
 */
export function scopeLearnings(
  all: Learning[],
  projects: Project[],
  filter: { project?: number; q?: string },
): Learning[] {
  const q = filter.q?.trim().toLowerCase();
  const path = projects.find((p) => p.id === filter.project)?.path;
  return all.filter(
    (l) =>
      (path === undefined ||
        l.project?.path === path ||
        (l.groupPath !== null && path.startsWith(`${l.groupPath}/`))) &&
      (!q ||
        l.text.toLowerCase().includes(q) ||
        ownerOf(l).toLowerCase().includes(q)),
  );
}
