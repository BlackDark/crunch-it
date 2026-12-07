import { inject, it } from "vitest";
import { gitlabAdmin } from "../../apps/server/src/test-support/gitlab/fixture.ts";
import {
  accessLevel,
  client,
  type MergeRequest,
  ok,
  openMergeRequest,
  record,
  uniqueName,
} from "./lib.ts";

const file = "quick-actions";

const variants: Record<string, (command: string) => string> = {
  plain: (c) => `Finding text.\n${c}`,
  "leading-two-spaces": (c) => `Finding text.\n  ${c}`,
  "bare-cr": (c) => `Finding text.\r${c}`,
  crlf: (c) => `Finding text.\r\n${c}`,
  "mid-line": (c) => `Finding text, see ${c}`,
  "inline-code": (c) => `Finding text.\n\`${c}\``,
  blockquote: (c) => `Finding text.\n> ${c}`,
  "html-comment": (c) => `Finding text.\n<!--\n${c}\n-->`,
  "backtick-fence": (c) => `Finding text.\n\`\`\`\n${c}\n\`\`\``,
  "backtick-fence-info": (c) => `Finding text.\n\`\`\`ts\n${c}\n\`\`\``,
  "four-backtick-fence": (c) => `Finding text.\n\`\`\`\`\n${c}\n\`\`\`\``,
  "longer-closing-fence": (c) => `Finding text.\n\`\`\`\n${c}\n\`\`\`\`\``,
  "tilde-fence": (c) => `Finding text.\n~~~\n${c}\n~~~`,
  "fence-indented-3": (c) => `Finding text.\n   \`\`\`\n${c}\n   \`\`\``,
  "indented-code": (c) => `Finding text.\n\n    ${c}`,
  "unclosed-fence": (c) => `Finding text.\n\`\`\`\n${c}`,
  "tilde-closes-backtick": (c) => `Finding text.\n\`\`\`\ncode\n~~~\n${c}`,
  "short-close-of-four": (c) => `Finding text.\n\`\`\`\`\ncode\n\`\`\`\n${c}`,
  "fence-in-list-item": (c) => `- Finding text.\n\n  \`\`\`\n  ${c}\n  \`\`\``,
  "list-fence-then-column-zero": (c) =>
    `- Finding text.\n  \`\`\`\n${c}\n  \`\`\``,
  "suggestion-fence": (c) =>
    `Finding text.\n\`\`\`suggestion:-0+0\n${c}\n\`\`\``,
};

it("runs quick actions in notes, drafts and summary notes", async () => {
  const admin = gitlabAdmin();
  const group = await admin.createGroup(uniqueName("acme"));
  const project = await admin.createProject(group.id, uniqueName("app"));
  const bot = await admin.createProjectAccessToken(
    project.id,
    accessLevel.developer,
  );
  const asRoot = client(inject("gitlabRootToken"));
  const asBot = client(bot.token);
  const p = `projects/${project.id}`;

  const contexts = ["note", "draft", "summary"] as const;
  for (const context of contexts) {
    for (const variant of Object.keys(variants)) {
      await ok(
        asRoot("POST", `${p}/labels`, {
          name: `${context}-${variant}`,
          color: "#428bca",
        }),
      );
    }
  }

  async function freshMergeRequest() {
    const { mr } = await openMergeRequest(asRoot, project, {
      [`src/${uniqueName("f")}.ts`]: "export const a = 1;\n",
    });
    return `${p}/merge_requests/${mr.iid}`;
  }
  const labels = async (mrPath: string) =>
    (await ok<MergeRequest>(asBot("GET", mrPath))).labels;
  const ran = (all: string[], context: string) =>
    Object.keys(variants).map((variant) => ({
      variant,
      ran: all.includes(`${context}-${variant}`),
    }));

  const notePath = await freshMergeRequest();
  const stored: Record<string, string> = {};
  for (const [variant, body] of Object.entries(variants)) {
    const reply = await asBot("POST", `${notePath}/notes`, {
      body: body(`/label ~${"note"}-${variant}`),
    });
    stored[variant] =
      reply.status < 300
        ? JSON.stringify((reply.body as { body: string }).body)
        : `${reply.status}`;
  }
  await record(
    file,
    "published note: which variants ran",
    ran(await labels(notePath), "note"),
  );
  await record(file, "published note: stored bodies", stored);

  const draftPath = await freshMergeRequest();
  for (const [variant, body] of Object.entries(variants)) {
    await ok(
      asBot("POST", `${draftPath}/draft_notes`, {
        note: body(`/label ~draft-${variant}`),
      }),
    );
  }
  await record(
    file,
    "draft note: labels before publish",
    await labels(draftPath),
  );
  const published = await asBot(
    "POST",
    `${draftPath}/draft_notes/bulk_publish`,
  );
  await record(file, "draft note: bulk_publish status", published.status);
  await record(
    file,
    "draft note: which variants ran",
    ran(await labels(draftPath), "draft"),
  );

  const summaryPath = await freshMergeRequest();
  const statuses: Record<string, number> = {};
  for (const [variant, body] of Object.entries(variants)) {
    const reply = await asBot(
      "POST",
      `${summaryPath}/draft_notes/bulk_publish`,
      {
        note: body(`/label ~summary-${variant}`),
      },
    );
    statuses[variant] = reply.status;
  }
  await record(file, "summary note: bulk_publish statuses", statuses);
  await record(
    file,
    "summary note: which variants ran",
    ran(await labels(summaryPath), "summary"),
  );

  const approvePath = await freshMergeRequest();
  await ok(
    asBot("POST", `${approvePath}/notes`, { body: "Looks good.\n/approve" }),
  );
  const approvals = await ok<{ approved_by: { user: { username: string } }[] }>(
    asBot("GET", `${approvePath}/approvals`),
  );
  await record(file, "Q5: /approve in a bot note", {
    approvedBy: approvals.approved_by.map((a) =>
      a.user.username === bot.username ? "bot" : a.user.username,
    ),
  });
});
