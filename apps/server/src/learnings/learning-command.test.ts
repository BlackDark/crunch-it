import { describe, expect, it } from "vitest";
import { seedRuns } from "../test-support/run-seed.ts";
import {
  type LearningInput,
  learningReply,
  stated,
  webLearningUrl,
} from "./learning-command.ts";
import { addLearning, type LearningTarget } from "./learning-store.ts";

const caps = { maxActive: 2, maxActiveBytes: 8192, maxPending: 20 };

async function setup() {
  const { sql } = await seedRuns([
    { path: "platform/api", events: [null, null, null, null] },
    { path: "platform/other" },
  ]);
  const projects = await sql<{ id: string; path: string }[]>`
    select id, path from project order by id`;
  const target = (index: number): LearningTarget => ({
    forgeInstanceId: 1,
    projectId: Number(projects[index]?.id),
    projectPath: projects[index]?.path ?? "",
  });
  const events = (
    await sql<{ id: string }[]>`select id from event order by id`
  ).map((e) => Number(e.id));
  const api = target(0);
  const reply = (
    command: LearningInput["command"],
    options: { maintainer?: boolean; event?: number } = {},
  ) =>
    learningReply(sql, {
      target: api,
      command,
      actor: { username: "maria", maintainer: options.maintainer ?? true },
      eventId: events[options.event ?? 0] ?? 0,
      botUsername: "crunchbot",
      caps,
    });
  const state = async (id: number) =>
    (
      await sql<
        { state: string }[]
      >`select state from learning where id = ${id}`
    )[0]?.state;
  return { sql, api, other: target(1), reply, state };
}

const idIn = (text: string) => Number(/#(\d+)/.exec(text)?.[1]);

describe("learning commands", () => {
  it("makes a Maintainer's rule active at once and names it", async () => {
    const { reply, state } = await setup();

    const answer = await reply({
      action: "learn",
      rule: "Raw SQL is fine in `migrations/`.",
    });

    expect(answer.refused).toBe(false);
    expect(answer.text).toMatch(/^Learning #\d+ is active:/);
    expect(answer.text).toContain("> Raw SQL is fine in `migrations/`.");
    expect(await state(idIn(answer.text))).toBe("active");
  });

  it("proposes a Developer's rule with the command that confirms it, once per note", async () => {
    const { sql, reply, state } = await setup();
    const learn = { action: "learn", rule: "Line one.\nLine two." } as const;

    const answer = await reply(learn, { maintainer: false });
    const again = await reply(learn, { maintainer: false });

    const id = idIn(answer.text);
    expect(answer.text).toBe(
      [
        `Proposed Learning #${id}:`,
        "",
        "> Line one.\n> Line two.",
        "",
        `A Maintainer confirms it with \`@crunchbot learn accept ${id}\``,
      ].join("\n"),
    );
    expect(await state(id)).toBe("pending");
    expect(again.text).toBe(answer.text);
    const [count] = await sql<
      { n: number }[]
    >`select count(*)::int as n from learning`;
    expect(count?.n).toBe(1);
  });

  it("accepts a pending Learning of this Project only", async () => {
    const { sql, other, reply, state } = await setup();
    const proposed = idIn(
      (await reply({ action: "learn", rule: "A rule." }, { maintainer: false }))
        .text,
    );
    const elsewhere = await addLearning(
      sql,
      other,
      { text: "Theirs.", active: false, source: "cli", author: "ops" },
      caps,
    );
    const foreign = elsewhere.ok ? elsewhere.value.id : 0;

    const accepted = await reply(
      { action: "accept", id: proposed },
      { event: 1 },
    );
    const twice = await reply({ action: "accept", id: proposed }, { event: 2 });
    const refused = await reply(
      { action: "accept", id: foreign },
      { event: 3 },
    );

    expect(accepted).toEqual({
      refused: false,
      text: `Learning #${proposed} is active:\n\n> A rule.`,
    });
    expect(await state(proposed)).toBe("active");
    expect(twice).toEqual({
      refused: true,
      text: `Learning #${proposed} is not pending; it is active.`,
    });
    expect(refused).toEqual({
      refused: true,
      text: `There is no Learning #${foreign} in this Project.`,
    });
    expect(await state(foreign)).toBe("pending");
  });

  it("refuses a rule past the cap and names it", async () => {
    const { reply } = await setup();
    await reply({ action: "learn", rule: "One." }, { event: 0 });
    await reply({ action: "learn", rule: "Two." }, { event: 1 });

    const third = await reply(
      { action: "learn", rule: "Three." },
      { event: 2 },
    );

    expect(third).toEqual({
      refused: true,
      text: "Not stored: this Project has reached its cap of 2 active Learnings.",
    });
  });

  it("forgets one Learning and resets the rest under a reset id", async () => {
    const { reply, state } = await setup();
    const first = idIn((await reply({ action: "learn", rule: "One." })).text);
    const second = idIn(
      (await reply({ action: "learn", rule: "Two." }, { event: 1 })).text,
    );

    const forgot = await reply({ action: "forget", id: first }, { event: 2 });
    const reset = await reply({ action: "reset" }, { event: 3 });

    expect(forgot).toEqual({
      refused: false,
      text: `Learning #${first} is disabled. The host CLI can enable it again.`,
    });
    expect(reset.refused).toBe(false);
    expect(reset.text).toMatch(
      /^Disabled 1 Learning of this Project under reset \d+\. The host CLI restores them with `crunch-it learnings restore --reset \d+`\.$/,
    );
    expect(await state(second)).toBe("disabled");
  });

  it("lists the Learnings that reach the Project, groups first", async () => {
    const { sql, reply } = await setup();
    expect((await reply({ action: "list" })).text).toBe(
      "No active or pending Learnings reach this Project.",
    );
    await addLearning(
      sql,
      { forgeInstanceId: 1, groupPath: "platform" },
      { text: "Group rule.", active: true, source: "cli", author: "ops" },
      caps,
    );
    const own = idIn(
      (
        await reply(
          { action: "learn", rule: "Two\nlines." },
          { maintainer: false },
        )
      ).text,
    );
    await sql`
      update learning set confirmed_at = now() - interval '100 days'
      where scope = 'group'`;

    const listed = await reply({ action: "list" }, { event: 1 });

    expect(listed.text).toBe(
      [
        "Learnings that reach this Project:",
        "",
        `- #${own - 1} (group \`platform\`, stale): Group rule.`,
        `- #${own} (pending): Two lines.`,
      ].join("\n"),
    );
  });
});

describe("web app links in Learning replies", () => {
  const forge = (oauth: boolean) => ({
    kind: "gitlab" as const,
    baseUrl: "https://gitlab.example.com/",
    credentials: {},
    groups: [],
    projects: [],
    ...(oauth
      ? { oauth: { clientId: "c", clientSecretEnv: "S", admins: [] } }
      : {}),
  });

  it("links a pending Learning to its page when the Forge signs in to the web app", () => {
    const url = webLearningUrl(
      { publicUrl: "https://crunch.example.com/", forges: [forge(true)] },
      "https://gitlab.example.com",
    );
    const pending = {
      id: 12,
      scope: "project" as const,
      groupPath: null,
      text: "Money in cents",
      state: "pending" as const,
      author: "maria",
      createdAt: new Date(),
      confirmedAt: null,
      lastAppliedAt: null,
    };
    expect(stated(pending, "crunchbot", url).split("\n").at(-1)).toBe(
      "A Maintainer confirms it with `@crunchbot learn accept 12` or [in the web app](https://crunch.example.com/learnings?state=all&id=12).",
    );
  });

  it("has no link without web sign-in or a public URL", () => {
    expect(
      webLearningUrl(
        { publicUrl: "https://crunch.example.com", forges: [forge(false)] },
        "https://gitlab.example.com",
      ),
    ).toBeUndefined();
    expect(
      webLearningUrl({ forges: [forge(true)] }, "https://gitlab.example.com"),
    ).toBeUndefined();
  });
});
