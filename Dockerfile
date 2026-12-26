# GateBay web app. Build from the repository root:  docker build -t gatebay-web .
# Configuration comes from environment variables at run time (see .env.example); nothing secret is baked in.
FROM node:26-bookworm-slim AS build
WORKDIR /app
# Prisma's migration engine needs openssl to pick the right binary.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages packages
COPY db db
RUN npm ci
# The Prisma client is generated from the schema; the URL is only read by the generator, never connected to.
RUN DATABASE_URL_MIGRATE=postgresql://build:build@localhost:5432/build npm run db:generate
COPY apps apps
COPY tools tools
COPY deploy/scripts deploy/scripts
COPY deploy/free deploy/free
COPY tsconfig.base.json ./
RUN APP_SECRET=build-time-placeholder-not-used-at-runtime-0123456789 \
    DATABASE_URL_APP=postgresql://build:build@localhost:5432/build \
    npm run build --workspace apps/web
# Only what runs goes into the final image. tsx (worker, tools) and prisma (migrations) are runtime dependencies.
# npm keeps two things nothing uses at run time: Playwright (an optional peer of Next.js) and the musl builds of native
# packages, which are for Alpine. This image is Debian.
RUN npm prune --omit=dev --no-audit --no-fund \
    && rm -rf apps/web/.next/cache node_modules/@playwright node_modules/playwright node_modules/playwright-core \
       node_modules/@next/swc-*-musl node_modules/@img/*musl* node_modules/@node-rs/*-musl

FROM node:26-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production CHECKPOINT_DISABLE=1 NEXT_TELEMETRY_DISABLED=1
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /app /app
# A new named volume copies the ownership of this folder, so the non-root web and worker can both write photos.
RUN mkdir -p /data/images apps/web/.next/cache && chown -R node:node /data/images apps/web/.next/cache && chmod 700 /data/images
# npm is not needed to run anything (`node --run` starts package.json scripts), and its own packages are where the known
# vulnerabilities of the base image were.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg
USER node
EXPOSE 3000
# Migrations are a separate step (node --run db:migrate) run by the deploy, never by the web container.
CMD ["sh", "-c", "cd apps/web && exec node ../../node_modules/next/dist/bin/next start"]
