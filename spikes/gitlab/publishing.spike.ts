import { createHash } from "node:crypto";
import { inject, it } from "vitest";
import { gitlabAdmin } from "../../apps/server/src/test-support/gitlab/fixture.ts";
import {
  accessLevel,
  addMember,
  client,
  commitFiles,
  createHuman,
  hookRecorder,
  type MergeRequest,
  ok,
  railsRunner,
  record,
  settled,
  summarise,
  uniqueName,
  until,
} from "./lib.ts";

const file = "publishing";
const lines = (n: number, tag = "") =>
  `${Array.from({ length: n }, (_, i) => `const line${i + 1} = ${i + 1};${tag}`).join("\n")}\n`;

type Discussion = {
  id: string;
  individual_note: boolean;
  notes: {
    id: number;
    type: string | null;
    body: string;
    resolvable: boolean;
    resolved: boolean;
    author: { username: string };
    position?: unknown;
  }[];
};

it("publishes draft notes and discussions", async () => {
  const admin = gitlabAdmin();
  const group = await admin.createGroup(uniqueName("acme"));
  const project = await admin.createProject(group.id, uniqueName("app"));
  const alice = await createHuman(admin, "alice");
  await addMember(admin, project.id, alice.id, accessLevel.developer);
  const bot = await admin.createProjectAccessToken(
    project.id,
    accessLevel.developer,
  );
  const asRoot = client(inject("gitlabRootToken"));
  const asAlice = client(alice.token);
  const asBot = client(bot.token);
  const p = `projects/${project.id}`;

  await commitFiles(asRoot, project, project.defaultBranch, "base files", [
    { action: "create", file_path: "src/base.ts", content: lines(20) },
    { action: "create", file_path: "src/old.ts", content: lines(5) },
  ]);
  const branch = uniqueName("change");
  await commitFiles(
    asAlice,
    project,
    branch,
    "change files",
    [
      { action: "create", file_path: "src/app.ts", content: lines(20) },
      {
        action: "update",
        file_path: "src/base.ts",
        content: lines(20).replace("line10 = 10;", "line10 = 100;"),
      },
      {
        action: "move",
        previous_path: "src/old.ts",
        file_path: "src/new.ts",
        content: lines(5).replace("line1 = 1;", "line1 = 11;"),
      },
    ],
    project.defaultBranch,
  );
  const opened = await ok<MergeRequest>(
    asAlice("POST", `${p}/merge_requests`, {
      source_branch: branch,
      target_branch: project.defaultBranch,
      title: "spike publishing",
    }),
  );
  const mrPath = `${p}/merge_requests/${opened.iid}`;
  let mr = await settled(asAlice, project, opened.iid);
  const hooks = await hookRecorder(admin, project);

  const at = (
    path: string,
    pos: object,
    refs = mr.diff_refs,
    oldPath = path,
  ) => ({
    position_type: "text",
    ...refs,
    old_path: oldPath,
    new_path: path,
    ...pos,
  });

  // Q1, Q2, Q17
  const general = await asBot("POST", `${mrPath}/draft_notes`, {
    note: "General remark without a position.",
  });
  const onLine = await asBot("POST", `${mrPath}/draft_notes`, {
    note: "Remark on line 2.",
    position: at("src/app.ts", { new_line: 2 }),
  });
  await record(file, "draft note create statuses", {
    general: general.status,
    onLine: onLine.status,
    body: onLine.body,
  });
  hooks.drain();
  const published = await fetch(
    `${inject("gitlabUrl")}/api/v4/${mrPath}/draft_notes/bulk_publish`,
    { method: "POST", headers: { "PRIVATE-TOKEN": bot.token } },
  );
  await record(file, "Q1: bulk_publish response", {
    status: published.status,
    contentType: published.headers.get("content-type"),
    body: await published.text(),
  });
  const publishHooks = await hooks.collect(
    (all) => all.filter((h) => h.event === "Note Hook").length >= 2,
    5000,
    30_000,
  );
  await record(
    file,
    "Q2: hooks fired by bulk_publish of 2 drafts",
    summarise(publishHooks),
  );

  const describe = async () =>
    (await ok<Discussion[]>(asBot("GET", `${mrPath}/discussions?per_page=100`)))
      .filter(
        (d) =>
          !d.notes[0]?.body.startsWith("added") &&
          d.notes[0]?.author.username === bot.username,
      )
      .map((d) => ({
        id: d.id,
        individual_note: d.individual_note,
        notes: d.notes.map((n) => ({
          id: n.id,
          type: n.type,
          body: n.body,
          resolvable: n.resolvable,
          resolved: n.resolved,
          hasPosition: Boolean(n.position),
        })),
      }));
  await record(
    file,
    "Q17: discussions after publishing drafts",
    await describe(),
  );

  // Q12
  const plain = await ok<{ id: string }>(
    asBot("POST", `${mrPath}/discussions`, { body: "Positionless finding." }),
  );
  await ok(
    asAlice("POST", `${mrPath}/discussions/${plain.id}/notes`, {
      body: "I disagree.",
    }),
  );
  const resolve = await asBot(
    "PUT",
    `${mrPath}/discussions/${plain.id}?resolved=true`,
  );
  const afterResolve = await ok<Discussion>(
    asBot("GET", `${mrPath}/discussions/${plain.id}`),
  );
  await record(file, "Q12: positionless discussion, human reply, resolve", {
    resolveStatus: resolve.status,
    individual_note: afterResolve.individual_note,
    notes: afterResolve.notes.map((n) => ({
      author: n.author.username === bot.username ? "bot" : "alice",
      type: n.type,
      resolvable: n.resolvable,
      resolved: n.resolved,
    })),
  });

  // Q16
  async function tryDraft(label: string, position: object) {
    const created = await asBot("POST", `${mrPath}/draft_notes`, {
      note: label,
      position,
    });
    let publish: { status: number; body: unknown } | undefined;
    if (created.status < 300) {
      const id = (created.body as { id: number }).id;
      publish = await asBot("PUT", `${mrPath}/draft_notes/${id}/publish`);
    }
    const direct = await asBot("POST", `${mrPath}/discussions`, {
      body: `${label} (direct)`,
      position,
    });
    const notes = await ok<Discussion["notes"]>(
      asBot("GET", `${mrPath}/notes?per_page=100&sort=desc`),
    );
    const result = notes.find((n) => n.body === label);
    const leftover = await ok<unknown[]>(asBot("GET", `${mrPath}/draft_notes`));
    await record(file, `Q16: ${label}`, {
      draftCreate: {
        status: created.status,
        body: created.status < 300 ? "ok" : created.body,
      },
      draftPublish: publish,
      publishedNote: result
        ? {
            type: result.type,
            resolvable: result.resolvable,
            position: result.position ?? null,
          }
        : "none",
      draftsLeft: leftover.length,
      directDiscussion: {
        status: direct.status,
        body: direct.status < 300 ? "ok" : direct.body,
      },
    });
  }

  await tryDraft("added line", at("src/app.ts", { new_line: 3 }));
  await tryDraft("bad line number", at("src/app.ts", { new_line: 999 }));
  await tryDraft(
    "context line with only new_line",
    at("src/base.ts", { new_line: 8 }),
  );
  await tryDraft(
    "context line with old_line and new_line",
    at("src/base.ts", { old_line: 8, new_line: 8 }),
  );
  await tryDraft(
    "removed line with old_line",
    at("src/base.ts", { old_line: 10 }),
  );
  await tryDraft(
    "unchanged line outside any hunk",
    at("src/base.ts", { old_line: 1, new_line: 1 }),
  );
  await tryDraft(
    "renamed file, added line",
    at("src/new.ts", { new_line: 1 }, mr.diff_refs, "src/old.ts"),
  );
  await tryDraft(
    "renamed file, new path only as old_path",
    at("src/new.ts", { new_line: 1 }),
  );

  const staleRefs = mr.diff_refs;
  await commitFiles(asAlice, project, branch, "move head", [
    { action: "update", file_path: "src/app.ts", content: lines(20, " // v2") },
  ]);
  mr = await until(async () => {
    const current = await settled(asAlice, project, opened.iid);
    return current.diff_refs?.head_sha !== staleRefs?.head_sha
      ? current
      : undefined;
  });
  await tryDraft(
    "stale head_sha after a push",
    at("src/app.ts", { new_line: 3 }, staleRefs),
  );
  const staleDraft = await asBot("POST", `${mrPath}/draft_notes`, {
    note: "stale for bulk publish",
    position: at("src/app.ts", { new_line: 4 }, staleRefs),
  });
  const staleBulk = await asBot("POST", `${mrPath}/draft_notes/bulk_publish`);
  const staleNote = (await describe()).find(
    (d) => d.notes[0]?.body === "stale for bulk publish",
  );
  await record(file, "Q16: stale draft through bulk_publish", {
    draftCreate: staleDraft.status,
    bulkPublish: staleBulk.status,
    published: staleNote,
  });

  // Q18 and Q13 (suggestion fences)
  const lineCode = (path: string, oldLine: number, newLine: number) =>
    `${createHash("sha1").update(path).digest("hex")}_${oldLine}_${newLine}`;
  const range = {
    line_range: {
      start: {
        line_code: lineCode("src/app.ts", 0, 3),
        type: "new",
        new_line: 3,
      },
      end: {
        line_code: lineCode("src/app.ts", 0, 5),
        type: "new",
        new_line: 5,
      },
    },
  };
  const suggestionCases: [string, object, string][] = [
    ["range 3-5, plain suggestion", range, "```suggestion\nX\n```"],
    ["range 3-5, -0+0", range, "```suggestion:-0+0\nX\n```"],
    ["range 3-5, -2+0", range, "```suggestion:-2+0\nX\n```"],
    ["single line 5, -2+0", {}, "```suggestion:-2+0\nX\n```"],
    ["single line 5, -0+1", {}, "```suggestion:-0+1\nX\n```"],
    [
      "range 3-5, four-backtick fence with inner fence",
      range,
      "````suggestion:-2+0\n```\nX\n```\n````",
    ],
    ["range 3-5, tilde fence", range, "~~~suggestion:-2+0\nX\n~~~"],
  ];
  const suggestionNotes: Record<string, number | string> = {};
  for (const [label, extra, body] of suggestionCases) {
    const created = await asBot("POST", `${mrPath}/discussions`, {
      body,
      position: at("src/app.ts", { new_line: 5, ...extra }),
    });
    suggestionNotes[label] =
      created.status < 300
        ? ((created.body as Discussion).notes[0]?.id ?? 0)
        : `${created.status} ${JSON.stringify(created.body)}`;
  }
  const ids = Object.values(suggestionNotes).filter(
    (v) => typeof v === "number",
  );
  const output = await railsRunner(
    `puts Note.where(id: [${ids.join(",")}]).map { |n| { id: n.id, line_range: n.position&.line_range, suggestions: n.suggestions.map { |s| s.slice(:from_line, :to_line, :lines_above, :lines_below, :from_content, :to_content) } } }.to_json`,
  );
  const byId = new Map(
    (JSON.parse(output.split("\n").at(-1) ?? "[]") as { id: number }[]).map(
      (n) => [n.id, n],
    ),
  );
  await record(
    file,
    "Q18/Q13: suggestions stored per note",
    Object.fromEntries(
      Object.entries(suggestionNotes).map(([label, id]) => [
        label,
        typeof id === "number" ? byId.get(id) : id,
      ]),
    ),
  );
  await hooks.close();
});
