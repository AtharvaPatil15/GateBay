import { defineConfig } from 'prisma/config';

// Migrations run as app_migrate (the schema owner). The app never uses this URL.
export default defineConfig({
  schema: './schema.prisma',
  migrations: { path: './migrations' },
  datasource: { url: process.env.DATABASE_URL_MIGRATE ?? '' },
});
