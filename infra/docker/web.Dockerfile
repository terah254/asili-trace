# Build from the repository root: docker build -f infra/docker/web.Dockerfile .
# Debian 13 (trixie). The default node:24-slim tag is still Debian 12. See docs/decisions.md.
FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS node

FROM node AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NEXT_STANDALONE=1 NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/field/package.json apps/field/
RUN pnpm install --frozen-lockfile --filter asili-trace --filter @asili-trace/web...
COPY packages/shared packages/shared
COPY apps/web apps/web
# Builds the shared package first, because the web app imports its built files.
RUN pnpm --filter @asili-trace/web... run build

# The container doesn't use npm, Corepack or Yarn, which come with the Node.js image.
FROM node AS node-files
RUN rm -r /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
  /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v*

# Copying the files into an empty image means the removed tools aren't kept in a lower layer
# either. PATH and ENTRYPOINT repeat the Node.js image's settings.
FROM scratch AS runtime
COPY --from=node-files / /
ENTRYPOINT ["docker-entrypoint.sh"]
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /srv
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
