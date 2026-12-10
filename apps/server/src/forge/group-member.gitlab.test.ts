import { describe, expect, inject, it } from "vitest";
import {
  accessLevel,
  gitlabAdmin,
  uniqueName,
} from "../test-support/gitlab/fixture.ts";
import { gitlabClient } from "./gitlab.ts";

/** A user with no token of its own: the Bot User reads its roles. */
async function user() {
  const username = uniqueName("human");
  return gitlabAdmin().api<{ id: number }>("POST", "users", {
    username,
    name: username,
    email: `${username}@example.com`,
    password: "Xq7c4e1b90d2f6a83e5Zz",
    skip_confirmation: true,
  });
}

/** A private group with a subgroup and a Project, and a Maintainer on the outer group. */
async function estate() {
  const gitlab = gitlabAdmin();
  const outer = await gitlab.createGroup(uniqueName("crunch-it-test"));
  const inner = await gitlab.createGroup("inner", outer.id);
  const project = await gitlab.createProject(inner.id, "app");
  const maintainer = await user();
  const stranger = await user();
  await gitlab.api("POST", `groups/${outer.id}/members`, {
    user_id: maintainer.id,
    access_level: accessLevel.maintainer,
  });
  return { gitlab, outer, inner, project, maintainer, stranger };
}

/** The role, or the HTTP status of the refusal. */
async function roleOrStatus(token: string, groupPath: string, userId: number) {
  const member = await gitlabClient(inject("gitlabUrl"), token).groupMember(
    groupPath,
    userId,
  );
  return member.ok ? member.value.access_level : member.status;
}

describe("group roles through the Bot User", () => {
  it("a group token reads inherited roles on a subgroup", async () => {
    const { gitlab, outer, inner, maintainer, stranger } = await estate();
    const bot = await gitlab.createGroupAccessToken(
      outer.id,
      accessLevel.developer,
      ["api"],
    );
    expect(await roleOrStatus(bot.token, inner.full_path, maintainer.id)).toBe(
      accessLevel.maintainer,
    );
    expect(await roleOrStatus(bot.token, inner.full_path, stranger.id)).toBe(
      404,
    );
  });

  it("a Project token cannot see its private parent group, so only admins change it", async () => {
    const { gitlab, inner, project, maintainer } = await estate();
    const bot = await gitlab.createProjectAccessToken(
      project.id,
      accessLevel.developer,
    );
    // GitLab answers 403 or 404 (19.6.3 gives both across runs): either way the group is hidden.
    expect([403, 404]).toContain(
      await roleOrStatus(bot.token, inner.full_path, maintainer.id),
    );
  });
});
