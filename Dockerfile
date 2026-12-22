# GateBay web app. Build from the repository root:  docker build -t gatebay-web .
# Configuration comes from environment variables at run time (see .env.example); nothing secret is baked in.
FROM node:22-bookworm-slim AS build
WORKDIR /app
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
COPY tsconfig.base.json ./
RUN APP_SECRET=build-time-placeholder-not-used-at-runtime-0123456789 \
    DATABASE_URL_APP=postgresql://build:build@localhost:5432/build \
    npm run build --workspace apps/web

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
USER node
EXPOSE 3000
# Migrations are a separate step (npm run db:migrate) run by the deploy, never by the web container.
CMD ["npm", "run", "start", "--workspace", "apps/web"]
