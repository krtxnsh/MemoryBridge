import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Prisma 7 configuration. The datasource URL moved out of schema.prisma; the CLI
// (generate / migrate / studio) reads it from here, while the application supplies
// it to PrismaClient at runtime through the pg driver adapter (see src/config/prisma.ts).
export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    // CLI operations (migrate / studio) must use a DIRECT connection, not a
    // pooled/PgBouncer endpoint — pooled connections break migrations (advisory
    // locks, prepared statements). Neon exposes the direct URL as
    // DATABASE_URL_UNPOOLED / POSTGRES_URL_NON_POOLING; fall back to DATABASE_URL
    // (and finally a local default) when no managed database is wired.
    url:
      process.env.DATABASE_URL_UNPOOLED ??
      process.env.POSTGRES_URL_NON_POOLING ??
      process.env.DATABASE_URL ??
      'postgresql://postgres:password@localhost:5432/memorybridge?schema=public'
  },
  migrations: {
    path: 'prisma/migrations'
  }
});
