# Build from the repository root: docker build -f infra/docker/web.Dockerfile .
FROM node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS base
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NEXT_STANDALONE=1
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/field/package.json apps/field/
RUN pnpm install --frozen-lockfile --filter asili-trace --filter @asili-trace/web...
COPY apps/web apps/web
RUN pnpm --filter @asili-trace/web run build

FROM base AS runtime
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /srv
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
