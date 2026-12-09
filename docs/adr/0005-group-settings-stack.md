# Group settings stack across ancestor groups

A Project in `platform/backend/api` reads only the nearest `crunch-it-settings` Project (`docs/config.md`), so guidance set on `platform` disappears as soon as `platform/backend` has its own settings Project. Groups want their guidance to reach every Project below them, so the group layer will read every `crunch-it-settings` Project from the outermost allow-list `groups` entry that contains the Project down to the Project's own group, and merge them top to bottom with the rules that already join the other layers. `instructions` and `review.pathInstructions` append and the list keys add, so a subgroup cannot remove a parent group's instructions or ignore entries. The existing scalar layer keys still take the nearest group's value, within the host's limits.

Status: decided, not built. #44 implements it; until then nearest-wins as `docs/config.md` describes stays in force.

GitLab groups have no repository of their own (group wikis need Premium), so a settings Project inside each group stays the place for group configuration.

## Consequences

Each level costs up to two Forge API reads when a Run starts (the settings Project lookup and the file read), and any failed read other than a 404 still fails the Run for retry. Deep group trees therefore make Run start slower and add ways for it to fail.
