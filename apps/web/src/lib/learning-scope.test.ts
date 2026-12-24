import { describe, expect, it } from "vitest";
import type { Learning, Project } from "./api.ts";
import { scopeLearnings } from "./learning-scope.ts";

const project = (id: number, path: string) =>
  ({ id, path, accessLevel: 40, canEdit: true }) as Project;

const learning = (
  id: number,
  owner: { project?: Project; group?: string },
  text = "Use tabs",
) =>
  ({
    id,
    text,
    project: owner.project
      ? { id: owner.project.id, path: owner.project.path }
      : null,
    groupPath: owner.group ?? null,
  }) as Learning;

const app = project(1, "acme/web/app");
const api = project(2, "acme/api");
const all = [
  learning(10, { project: app }, "Prefer signals"),
  learning(11, { group: "acme/web" }),
  learning(12, { group: "acme" }),
  learning(13, { project: api }),
  learning(14, { group: "other" }),
];
const ids = (list: Learning[]) => list.map((l) => l.id);

describe("scopeLearnings", () => {
  it("keeps a Project's own Learnings and those of every group above it", () => {
    expect(ids(scopeLearnings(all, [app, api], { project: app.id }))).toEqual([
      10, 11, 12,
    ]);
  });

  it("finds a Project with only inherited group Learnings", () => {
    const onlyGroups = all.filter((l) => l.project === null);
    expect(
      ids(scopeLearnings(onlyGroups, [app, api], { project: app.id })),
    ).toEqual([11, 12]);
  });

  it("scopes to a Project before the Projects have loaded", () => {
    expect(ids(scopeLearnings(all, [], { project: app.id }))).toEqual([
      10, 11, 12,
    ]);
    expect(scopeLearnings(all, [], { project: 99 })).toEqual([]);
  });

  it("matches the search text in the text and the owner", () => {
    expect(ids(scopeLearnings(all, [], { q: " SIGNALS " }))).toEqual([10]);
    expect(ids(scopeLearnings(all, [], { q: "acme/web" }))).toEqual([10, 11]);
  });
});
