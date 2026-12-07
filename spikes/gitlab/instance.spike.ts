import { it } from "vitest";
import { gitlabAdmin } from "../../apps/server/src/test-support/gitlab/fixture.ts";
import {
  accessLevel,
  client,
  commitFiles,
  createHuman,
  gitLsRemote,
  openMergeRequest,
  record,
  uniqueName,
  until,
} from "./lib.ts";

const file = "instance";

it("reads metadata, merge request refs and inherited members", async () => {
  const admin = gitlabAdmin();
  const group = await admin.createGroup(uniqueName("acme"));
  const subgroup = await admin.createGroup(uniqueName("team"), group.id);
  const project = await admin.createProject(subgroup.id, uniqueName("app"));
  const bot = await admin.createProjectAccessToken(
    project.id,
    accessLevel.developer,
  );
  const asBot = client(bot.token);
  const p = `projects/${project.id}`;

  const metadata = await asBot("GET", "metadata");
  await record(file, "Q15: GET /metadata as Developer project bot", metadata);

  const { branch, mr } = await openMergeRequest(asBot, project, {
    "src/a.ts": "export const a = 1;\n",
  });
  const mrRef = `refs/merge-requests/${mr.iid}/head`;
  const refBefore = (await gitLsRemote(bot.token, project.path)).find(
    (r) => r.ref === mrRef,
  );
  const pushed = await commitFiles(asBot, project, branch, "second", [
    {
      action: "update",
      file_path: "src/a.ts",
      content: "export const a = 2;\n",
    },
  ]);
  const head = pushed.id;
  const pushedAt = Date.now();
  const refAfter = await until(async () => {
    const ref = (await gitLsRemote(bot.token, project.path)).find(
      (r) => r.ref === mrRef,
    );
    return ref?.sha === head ? ref : undefined;
  });
  await record(file, "Q8: refs/merge-requests/<iid>/head", {
    beforePush: refBefore?.sha === mr.sha ? "matches head" : refBefore,
    afterPush: refAfter.sha === head ? "matches new head" : refAfter,
    millisecondsAfterPush: Date.now() - pushedAt,
  });

  const groupMember = await createHuman(admin, "groupdev");
  await admin.api("POST", `groups/${group.id}/members`, {
    user_id: groupMember.id,
    access_level: accessLevel.developer,
  });
  const outsider = await createHuman(admin, "outsider");
  const inherited = await asBot("GET", `${p}/members/all/${groupMember.id}`);
  const direct = await asBot("GET", `${p}/members/${groupMember.id}`);
  const notMember = await asBot("GET", `${p}/members/all/${outsider.id}`);
  const groupMembers = await asBot("GET", `groups/${group.id}/members/all`);
  await record(file, "Q19: members/all as Developer project bot", {
    groupInheritedViaPrivateParent: {
      status: inherited.status,
      access_level: (inherited.body as { access_level?: number }).access_level,
    },
    directLookupOfInheritedMember: direct.status,
    notAMember: notMember.status,
    groupMembersEndpoint: groupMembers.status,
  });
});
