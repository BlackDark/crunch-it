# crunch-it

A self-hosted service that reviews change requests on Git forges. It reacts to webhooks, runs an agent over the change, and publishes the outcome the way the forge's native review feature expects.

## Language

**Forge**:
A hosted Git service that holds Projects and sends webhooks. GitLab first, then GitHub and Gitea.
_Avoid_: platform, provider, host

**Project**:
A repository on a Forge that the service is configured to review.
_Avoid_: repo, repository

**Change Request**:
A proposed change from a source branch into a target branch. A merge request on GitLab, a pull request on GitHub.
_Avoid_: MR, PR, merge request, pull request (except when quoting a Forge)

**Bot User**:
The Forge account the service acts as. It is added as a reviewer on every Change Request it reviews, where the Forge lets it be added without displacing a human reviewer.
_Avoid_: service account, bot account

**Run**:
One execution of the review engine for one Change Request, started by one or more coalesced events.
_Avoid_: job, task

**Purpose**:
What a model call in a Run was made for: review, walkthrough, or reply. Whether the fallback model answered it is a separate fact, not a Purpose.
_Avoid_: role, phase, use case

**Review**:
The Findings and Verdict the Bot User publishes for one head commit in one Run, posted as one batch. A Review is incremental unless a command asks for a full one.
_Avoid_: report, scan

**Incremental Review**:
A Review of the changes in the Change Request's own diff since the last reviewed head commit. This is the default.

**Full Review**:
A Review of the whole Change Request. Runs for the first Review, when a command asks for it, and after a force push or a change of target branch.

**Cohort**:
One module-grouped slice of a large diff (over 15 files or 1,500 changed lines) reviewed in its own sequential agent session with full read-only repository access.
_Avoid_: chunk, batch, shard

**Finding**:
One issue a Review raises about the code. It is open, fixed, or dismissed.
_Avoid_: comment, issue, suggestion

**Thread**:
A Forge discussion anchored at a Finding, or started by a human, that the Bot User may answer.
_Avoid_: conversation

**Verdict**:
The outcome of a Review: requested changes, reviewed, or approved. Policy maps open Findings to it.
_Avoid_: result, status

**Status Comment**:
The single note per Change Request that the Bot User edits in place. It shows the newest Review's Verdict and open Findings, the running state, the Run history, and the cost.
_Avoid_: progress comment

**Reviewer Guide**:
The collapsed section of the Status Comment that tells a human where to start: review effort, risk, focus files and tests, each row switchable. Information only; it never changes the Verdict.
_Avoid_: summary, review summary

**Context Ref**:
The git ref from which skills and `AGENTS.md` are read for a Run. Defaults to the target branch.

**Learning**:
A rule about the code or conventions of a Project or group that the Bot User applies in later Reviews. People teach it, or the agent proposes it from dismissed Findings; it takes effect once a Maintainer confirms it or the host operator adds it.
_Avoid_: memory, knowledge, preference
