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

describe("group roles through the Bot User", () => {
  it("reads inherited roles on a private subgroup, with a group or a Project token", async () => {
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
    const groupBot = await gitlab.createGroupAccessToken(
      outer.id,
      accessLevel.developer,
      ["api"],
    );
    const projectBot = await gitlab.createProjectAccessToken(
      project.id,
      accessLevel.developer,
    );

    for (const bot of [groupBot, projectBot]) {
      const client = gitlabClient(inject("gitlabUrl"), bot.token);
      const member = await client.groupMember(inner.full_path, maintainer.id);
      expect(member.ok && member.value.access_level).toBe(
        accessLevel.maintainer,
      );
      const none = await client.groupMember(inner.full_path, stranger.id);
      expect(!none.ok && none.status).toBe(404);
    }
  });
});
