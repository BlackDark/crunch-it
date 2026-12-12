# A Solid SPA served by the api role, signed in through the Forge

The web app shows cost, budget caps, usage and Learnings to the people whose Projects crunch-it reviews, and lets a Maintainer decide on Learnings. It is a single-page app in `apps/web`, built to static files and served by the `api` role, so a deployment gains no process, port or image.

- **Solid 2 instead of React.** The stack preset names React. The maintainer chose Solid for its fine-grained reactivity and smaller runtime. Kobalte supplies accessible primitives (menus, selects, tooltips, toggle groups), Tailwind the styling, uPlot the charts, Paraglide the strings. TanStack Router (file-based) and TanStack Query run on their release candidates for Solid 2; the stable releases target Solid 1.
- **Sign-in through the Forge over OAuth, sessions in Postgres.** Better Auth runs inside the `api` role with a generic OAuth provider per Forge entry that has `oauth`. Sessions are rows, so every replica accepts them. Each provider has its own id, so GitHub or Gitea sign-in add a provider, not a redesign.
- **The service keeps no user token.** The OAuth token proves the identity and is dropped at once. Which Projects a user sees is asked of the Forge with the Bot User credential (membership with Reporter or higher, cached for 10 minutes); changes check Maintainer live. This avoids storing tokens of every user, at a cost: an `api` role that serves the web app holds the Bot User tokens of the Projects and the OAuth client secret, and reaches the Forge. Without web sign-in (no `oauth` on any Forge), `api` keeps holding no Forge credentials.
- **Types shared with the server, code not.** The app imports the Hono route types of `apps/server/src/web/api.ts` as types only, so the bundle holds no server code.

## Considered options

- **A separate frontend server or a static host.** One more thing to deploy and to put behind the same origin for cookies.
- **Personal access tokens or a reverse proxy instead of OAuth.** A token form asks people to create and paste secrets; a trusted header needs an identity-aware proxy most installations do not run. Both stay possible as further Better Auth plugins (backlog).
- **Using the user's own OAuth token for visibility.** Exact, but it means storing and refreshing every user's token.

## Consequences

The app sees a Project's data only when the Bot User can read its members, which it can for every onboarded Project. Membership changes on the Forge reach the app within 10 minutes or at the next sign-in. Group Learnings were initially excluded because no single Project role guards them; they are now managed in the app by checking group Maintainer membership (or `admins`). Running on release candidates means following their changes until they are stable.
