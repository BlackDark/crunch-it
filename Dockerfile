# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# Target platform (not $BUILDPLATFORM) so optional native binaries like @ast-grep/napi match the runtime arch.
FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b AS build
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=bun-cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production --filter @crunch-it/server
COPY packages/core/src packages/core/src
COPY apps/server/src apps/server/src
COPY apps/server/drizzle apps/server/drizzle

# The web app is static files: built once on the build platform, served by the api role.
# glibc, not Alpine: the Solid compiler ships no musl binary.
FROM --platform=$BUILDPLATFORM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS web
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=bun-cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --ignore-scripts --filter @crunch-it/web
COPY tsconfig.json ./
COPY apps/web apps/web
WORKDIR /app/apps/web
RUN bun run postinstall && bun run build

FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b
RUN apk add --no-cache fd git ripgrep
WORKDIR /app
COPY --from=build /app /app
COPY --from=web /app/apps/web/dist /app/apps/web/dist
USER 1000:1000
ENV NODE_ENV=production CRUNCH_IT_WEB_DIR=/app/apps/web/dist
EXPOSE 8080 8081 8082 8083
ENTRYPOINT ["bun", "apps/server/src/main.ts"]
