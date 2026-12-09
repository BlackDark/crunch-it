# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
FROM --platform=$BUILDPLATFORM node:26.14.0-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb AS build
RUN npm install --global pnpm@12.26.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --prod --store-dir /pnpm-store --filter @crunch-it/server...
COPY packages/core/src packages/core/src
COPY apps/server/src apps/server/src
COPY apps/server/drizzle apps/server/drizzle

FROM node:26.14.0-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb
RUN apk add --no-cache fd git ripgrep
WORKDIR /app
COPY --from=build /app /app
USER 1000:1000
ENV NODE_ENV=production
EXPOSE 8080 8081 8082 8083
ENTRYPOINT ["node", "apps/server/src/main.ts"]
