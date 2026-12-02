import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Prisma 7 configuration. The datasource URL moved out of schema.prisma; the CLI
// (generate / migrate / studio) reads it from here, while the application supplies
// it to PrismaClient at runtime through the pg driver adapter (see src/config/prisma.ts).
export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: process.env.DATABASE_URL ?? 'postgresql://postgres:password@localhost:5432/memorybridge?schema=public'
  },
  migrations: {
    path: 'prisma/migrations'
  }
});
