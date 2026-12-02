# Build from the repository root: docker build -f infra/docker/api.Dockerfile .
# Debian 13 (trixie). The default node:24-slim tag is still Debian 12. See docs/decisions.md.
FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS node

FROM node AS build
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
# The migration tool needs the development dependencies too, because that's where the Prisma
# command-line tool is. It also needs the migrations and Prisma's settings.
RUN pnpm --filter @asili-trace/api deploy /migrate \
  && cp -r apps/api/prisma apps/api/prisma.config.ts /migrate/

# The containers don't use npm, Corepack or Yarn, which come with the Node.js image.
FROM node AS node-files
RUN rm -r /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
  /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v*

# Copying the files into an empty image means the removed tools aren't kept in a lower layer
# either. PATH and ENTRYPOINT repeat the Node.js image's settings.
FROM scratch AS base
COPY --from=node-files / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ENTRYPOINT ["docker-entrypoint.sh"]

# Applies database migrations, then exits. Prisma uses Debian's OpenSSL library, which the base
# image includes. Building this stage downloads Prisma's schema engine, so it isn't downloaded
# when the container starts.
FROM base AS migrate
WORKDIR /srv/migrate
COPY --from=build /migrate ./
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
