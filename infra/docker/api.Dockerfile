# Build from the repository root: docker build -f infra/docker/api.Dockerfile .
FROM node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS base

FROM base AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CHECKPOINT_DISABLE=1
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/field/package.json apps/field/
RUN pnpm install --frozen-lockfile --filter asili-trace --filter @asili-trace/api...
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @asili-trace/api... run build
RUN pnpm --filter @asili-trace/api deploy --prod /out

# Applies database migrations, then exits. Building this stage also downloads Prisma's schema
# engine, so it isn't downloaded when the container starts.
FROM build AS migrate
# Prisma checks the OpenSSL version to choose the right engine. Without OpenSSL, it has to guess.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /repo/apps/api
RUN node_modules/.bin/prisma version
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

FROM base AS runtime
ENV NODE_ENV=production
WORKDIR /srv/api
COPY --from=build /out ./
USER node
EXPOSE 4000
CMD ["node", "dist/server.js"]
