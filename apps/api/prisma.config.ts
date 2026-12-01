import { defineConfig } from 'prisma/config';

// Prisma 7 doesn't load .env files. Generating the client doesn't need a database, so
// DATABASE_URL is only passed on when it's set. Commands that need it fail without it.
const url = process.env.DATABASE_URL;

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  ...(url ? { datasource: { url } } : {}),
});
