# Learnings live in Postgres, not in git

Configuration, `AGENTS.md` and skills come from git, where a protected branch and a merge request review every change (ADR 0003). Learnings do not. They are rows in Postgres, created by comment commands and confirmed by a Maintainer, because people teach the Bot User in the flow of a review and a merge request per rule would be too slow to use. A table also lets one Learning be disabled, restored or reset without a commit, records when the agent last applied it, and carries a scope column so group Learnings can follow without moving the storage.

## Considered options

- A `learnings.md` file in the Project or in `crunch-it-settings`, changed through a merge request the Bot User opens. This gives git history and review for free, but it needs write access for every Learning, and a Learning only takes effect after a merge.

## Consequences

Learnings are invisible in the repository and survive a clone of it only through the `crunch-it learnings export` command. Until the web UI exists, comment commands and the host CLI are the only way to see and manage them.
