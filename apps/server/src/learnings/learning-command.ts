import {
  findForge,
  type HostConfig,
  type LearningCaps,
  trimSlashes,
} from "@crunch-it/core";
import type postgres from "postgres";
import type { Sql } from "../db/client.ts";
import type { LearningCommand } from "../notes/note-intent.ts";
import {
  acceptLearning,
  addLearning,
  forgetLearning,
  type Learning,
  type LearningRefusal,
  type LearningTarget,
  type ListedLearning,
  listLearnings,
  resetLearnings,
} from "./learning-store.ts";

type Db = Sql | postgres.TransactionSql;

export type LearningInput = {
  target: LearningTarget;
  command: Exclude<LearningCommand, { action: "malformed" }>;
  /** Role checks are done; a Maintainer's rule is active at once. */
  actor: { username: string; maintainer: boolean };
  /** The note event, so a retried `learn` finds the Learning it created. */
  eventId: number;
  botUsername: string;
  caps: LearningCaps;
  /** The web app's page of a Learning, when the Forge signs in there. */
  learningUrl?: (id: number) => string;
};

export type LearningReply = { refused: boolean; text: string };

const quote = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

const answer = (text: string): LearningReply => ({ refused: false, text });
const refusal = (text: string): LearningReply => ({ refused: true, text });

function refusalText(error: LearningRefusal, id?: number) {
  switch (error.kind) {
    case "unknown":
      return `There is no Learning #${id} in this Project.`;
    case "not_pending":
      return `Learning #${id} is not pending; it is ${error.state}.`;
    case "cap":
      return error.cap === "active bytes"
        ? `Not stored: the active Learnings of this Project would exceed ${error.limit} bytes.`
        : `Not stored: this Project has reached its cap of ${error.limit} ${error.cap} Learnings.`;
  }
}

/**
 * A Learning's new state; a pending one with the command that confirms it,
 * and its page in the web app when there is one.
 */
export function stated(
  learning: Learning,
  botUsername: string,
  learningUrl?: (id: number) => string,
) {
  if (learning.state === "active")
    return `Learning #${learning.id} is active:\n\n${quote(learning.text)}`;
  const command = `\`@${botUsername} learn accept ${learning.id}\``;
  return [
    `Proposed Learning #${learning.id}:`,
    "",
    quote(learning.text),
    "",
    learningUrl
      ? `A Maintainer confirms it with ${command} or [in the web app](${learningUrl(learning.id)}).`
      : `A Maintainer confirms it with ${command}`,
  ].join("\n");
}

/** The web app's page of a Learning, when the Forge has web sign-in. */
export function webLearningUrl(
  host: Pick<HostConfig, "publicUrl" | "forges">,
  baseUrl: string,
) {
  if (host.publicUrl === undefined || !findForge(host.forges, baseUrl)?.oauth)
    return undefined;
  const app = trimSlashes(host.publicUrl);
  return (id: number) => `${app}/learnings?state=all&id=${id}`;
}

function listed(learnings: ListedLearning[]) {
  if (learnings.length === 0)
    return "No active or pending Learnings reach this Project.";
  const line = (learning: ListedLearning) => {
    const notes = [
      ...(learning.scope === "group"
        ? [`group \`${learning.groupPath}\``]
        : []),
      ...(learning.state === "pending" ? ["pending"] : []),
      ...(learning.stale ? ["stale"] : []),
    ];
    const text = learning.text.replace(/\s*\n\s*/g, " ");
    return `- #${learning.id}${notes.length > 0 ? ` (${notes.join(", ")})` : ""}: ${text}`;
  };
  return [
    "Learnings that reach this Project:",
    "",
    ...learnings.map(line),
  ].join("\n");
}

/**
 * Applies one Learning command and words its answer, or its refusal, which
 * counts towards the refusal limit.
 */
export async function learningReply(
  db: Db,
  input: LearningInput,
): Promise<LearningReply> {
  const { target, command } = input;
  switch (command.action) {
    case "learn": {
      const added = await addLearning(
        db,
        target,
        {
          text: command.rule,
          active: input.actor.maintainer,
          source: "command",
          author: input.actor.username,
          sourceEventId: input.eventId,
        },
        input.caps,
      );
      return added.ok
        ? answer(stated(added.value, input.botUsername, input.learningUrl))
        : refusal(refusalText(added.error));
    }
    case "accept": {
      const accepted = await acceptLearning(
        db,
        target,
        command.id,
        input.actor.username,
        input.caps,
      );
      return accepted.ok
        ? answer(stated(accepted.value, input.botUsername, input.learningUrl))
        : refusal(refusalText(accepted.error, command.id));
    }
    case "forget": {
      const forgotten = await forgetLearning(db, target, command.id);
      return forgotten.ok
        ? answer(
            `Learning #${command.id} is disabled. The host CLI can enable it again.`,
          )
        : refusal(
            forgotten.error.kind === "not_pending"
              ? `Learning #${command.id} is already ${forgotten.error.state}.`
              : refusalText(forgotten.error, command.id),
          );
    }
    case "reset": {
      const { count, resetId } = await resetLearnings(db, target);
      return answer(
        `Disabled ${count} Learning${count === 1 ? "" : "s"} of this Project under reset ${resetId}. The host CLI restores them with \`crunch-it learnings restore --reset ${resetId}\`.`,
      );
    }
    case "list":
      return answer(listed(await listLearnings(db, target)));
  }
}
