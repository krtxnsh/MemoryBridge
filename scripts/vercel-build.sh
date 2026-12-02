#!/usr/bin/env bash
# Vercel build for MemoryBridge (frontend + serverless backend).
# Kept in a script so vercel.json's buildCommand stays within the 256-char API limit.
set -euo pipefail

echo "==> Building frontend (vite)"
npm run build

echo "==> Installing backend dependencies"
cd backend
npm install

echo "==> Generating Prisma client"
npx prisma generate

echo "==> Applying database migrations (prisma migrate deploy)"
npx prisma migrate deploy

echo "==> Building backend (tsc)"
npm run build

if [ "${SEED_DATABASE:-}" = "true" ]; then
  echo "==> Seeding demo data (one-time)"
  NODE_ENV=development npx tsx prisma/seed.ts
else
  echo "==> Skipping seed (SEED_DATABASE != true)"
fi

echo "==> Build complete"
