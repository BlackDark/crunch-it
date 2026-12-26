# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# Target platform (not $BUILDPLATFORM) so optional native binaries like @ast-grep/napi match the runtime arch.
FROM oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645 AS build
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
FROM --platform=$BUILDPLATFORM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS web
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

FROM oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645
RUN apk add --no-cache fd git ripgrep tini
WORKDIR /app
COPY --from=build /app /app
COPY --from=web /app/apps/web/dist /app/apps/web/dist
USER 1000:1000
ENV NODE_ENV=production CRUNCH_IT_WEB_DIR=/app/apps/web/dist
EXPOSE 8080 8081 8082 8083
ENTRYPOINT ["/sbin/tini", "--", "bun", "apps/server/src/main.ts"]
