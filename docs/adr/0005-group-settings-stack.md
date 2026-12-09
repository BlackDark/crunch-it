# Group settings stack across ancestor groups

A Project in `platform/backend/api` used to read only the nearest `crunch-it-settings` Project, so guidance set on `platform` disappeared as soon as `platform/backend` had its own settings Project. Groups want their guidance to reach every Project below them, so the group layer now reads every `crunch-it-settings` Project from the allow-list entry's group down to the Project's own group, and merges them top to bottom with the same rules that join the other layers: `instructions` and `review.pathInstructions` append, the list keys add, and scalar keys take the nearest group's value. A subgroup cannot remove what a parent group set, which matches the tighten-only rule for host-only keys.

GitLab groups have no repository of their own (group wikis need Premium), so a settings Project inside each group stays the place for group configuration.

## Consequences

Each level is one more repository files API read when a Run starts, and any failed read other than a 404 still fails the Run for retry. Deep group trees therefore make Run start slower and add ways for it to fail.
