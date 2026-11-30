-- Auth hardening (T12): session revocation counter and Postgres-backed rate limiting.
-- Idempotent and additive only. Safe to run before or after the matching app deploy:
-- the app falls back to tokenVersion 0 and fails open on rate limiting while these are missing.

-- AlterTable (constant default: metadata-only on PostgreSQL 11+, no table rewrite)
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "tokenVersion" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE IF NOT EXISTS "RateLimit" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "resetAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RateLimit_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "RateLimit_resetAt_idx" ON "RateLimit"("resetAt");
