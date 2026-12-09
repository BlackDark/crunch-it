# Learnings live in Postgres, not in git

Configuration, `AGENTS.md` and skills come from git, where a protected branch and a Change Request review every change (ADR 0003). Learnings do not. They are rows in Postgres: people create them by comment commands and a Maintainer confirms them, the agent proposes them from dismissed Findings, and the host operator adds group Learnings through the CLI. A Change Request per rule would be too slow while people are in the middle of a Review. A table also lets one Learning be disabled, restored or reset without a commit, records when the agent last applied it, and carries a scope column so group Learnings need no other storage.

## Considered options

- A `learnings.md` file in the Project or in `crunch-it-settings`, changed through a Change Request the Bot User opens. This gives git history and review for free, but it needs write access for every Learning, and a Learning only takes effect after a merge.

## Consequences

Trust moves from branch protection to the Forge role checks the worker makes: a Learning is as trustworthy as the Maintainer check behind it, and its audit trail is the table, not git history. Learnings are not in the Project's files, so they leave the service only through an export command. Until the web UI exists, comment commands and the host CLI are the only way to see and manage them. None of these exist yet; #47 adds them.
