-- T40a (Migration 7): accounts / wallets. Spec: docs/specs/accounts.md.
--
-- Adds the "Account" table and "AccountType" enum, nullable "accountId" / "toAccountId" on
-- "Transaction" and "RecurringTransaction", their foreign keys (ON DELETE NO ACTION), one index, a
-- transfer CHECK constraint, and backfills one default "Cash" account per user with every existing
-- transaction assigned to it.
--
-- Additive only and idempotent (IF [NOT] EXISTS, guarded enum, catalog-guarded constraints, ON
-- CONFLICT DO NOTHING). The new columns are nullable with no DEFAULT (metadata-only, no table
-- rewrite) and the app's existing INSERT and SELECT statements are unchanged by them, so the
-- currently deployed code keeps working before and after this migration runs.
--
-- Default account id: md5('moneypilot:default-account:v1:' || userId)::uuid. It is deterministic so
-- this backfill, the app's lazy seed (same string hashed in TypeScript) and any re-run converge on
-- the same row. It is not a v5 UUID.
--
-- Backfill rules: users with no Account get "Cash" (type cash, opening balance 0). Transactions are
-- assigned only when the user's default account row exists, so orphan transactions (userId with no
-- "User" row) are skipped and cannot violate the foreign key. "RecurringTransaction" rows are not
-- backfilled: a NULL "accountId" resolves to the user's default account at read time. The UPDATE
-- does not touch "updatedAt". Legacy transfer rows keep "toAccountId" NULL (no balance effect).
--
-- Foreign keys use NO ACTION (checked at statement end), not RESTRICT, so DELETE "User" still
-- cascades through "Account" and "Transaction" in any order. Deleting an account that a
-- transaction references fails; the app archives instead.
--
-- Re-running after the code is live: do not. `prisma migrate deploy` never re-runs an applied
-- migration; a manual re-run would re-create a default "Cash" account for any user who deleted
-- theirs.
--
-- Locks: everything runs in one transaction, so the ALTER TABLE locks on "Transaction" and
-- "RecurringTransaction" and the row locks of the backfill UPDATE are held until commit. Run at a
-- quiet time. If a lock cannot be had within 5 seconds the transaction rolls back and no object
-- from this file is left behind, but `prisma migrate deploy` records the migration as failed (next
-- deploy: P3009). Do not just re-run it: see docs/db-runbook.md (Migration 7).
--
-- Rollback (only after a backup, and only if told to; the Account data and every transaction's
-- account assignment are lost). Dropping a column also drops the foreign keys, index and CHECK
-- constraints that involve it:
--   ALTER TABLE "Transaction"          DROP COLUMN IF EXISTS "toAccountId", DROP COLUMN IF EXISTS "accountId";
--   ALTER TABLE "RecurringTransaction" DROP COLUMN IF EXISTS "toAccountId", DROP COLUMN IF EXISTS "accountId";
--   DROP TABLE IF EXISTS "Account";
--   DROP TYPE IF EXISTS "AccountType";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261202100000_accounts';
-- Normally leave the additive objects in place and just redeploy the previous code.

-- Fail fast instead of queueing behind a long-running transaction (and blocking others behind us).
SET LOCAL lock_timeout = '5s';

-- CreateEnum
DO $$
BEGIN
    CREATE TYPE "AccountType" AS ENUM ('cash', 'mobile_wallet', 'bank', 'card', 'other');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END
$$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "Account" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "AccountType" NOT NULL,
    "openingBalance" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- AlterTable
-- Nullable, no DEFAULT: metadata-only change, no rewrite.
ALTER TABLE "Transaction"
    ADD COLUMN IF NOT EXISTS "accountId" TEXT,
    ADD COLUMN IF NOT EXISTS "toAccountId" TEXT;

ALTER TABLE "RecurringTransaction"
    ADD COLUMN IF NOT EXISTS "accountId" TEXT,
    ADD COLUMN IF NOT EXISTS "toAccountId" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Account_userId_idx" ON "Account"("userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Account_userId_name_key" ON "Account"("userId", "name");

-- CreateIndex
-- Serves the foreign-key check when an account is deleted.
CREATE INDEX IF NOT EXISTS "Transaction_accountId_idx" ON "Transaction"("accountId");

-- AddForeignKey
-- Each constraint is created only if its name does not exist yet on that table.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Account_userId_fkey' AND conrelid = '"Account"'::regclass) THEN
        ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey"
            FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Transaction_accountId_fkey' AND conrelid = '"Transaction"'::regclass) THEN
        ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_accountId_fkey"
            FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Transaction_toAccountId_fkey' AND conrelid = '"Transaction"'::regclass) THEN
        ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_toAccountId_fkey"
            FOREIGN KEY ("toAccountId") REFERENCES "Account"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RecurringTransaction_accountId_fkey' AND conrelid = '"RecurringTransaction"'::regclass) THEN
        ALTER TABLE "RecurringTransaction" ADD CONSTRAINT "RecurringTransaction_accountId_fkey"
            FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RecurringTransaction_toAccountId_fkey' AND conrelid = '"RecurringTransaction"'::regclass) THEN
        ALTER TABLE "RecurringTransaction" ADD CONSTRAINT "RecurringTransaction_toAccountId_fkey"
            FOREIGN KEY ("toAccountId") REFERENCES "Account"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
    END IF;
END
$$;

-- AddCheck
-- Defence in depth (raw SQL only, Prisma ignores CHECK constraints): a destination account only
-- exists on a transfer, and that transfer has a source account ("accountId" IS NOT NULL) that
-- differs from the destination. Rows without "toAccountId" are unconstrained (legacy transfers and
-- every row the old code writes keep NULL accounts). No existing row has "toAccountId" set, so
-- adding the constraint cannot fail.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Transaction_transfer_accounts_check' AND conrelid = '"Transaction"'::regclass) THEN
        ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_transfer_accounts_check"
            CHECK ("toAccountId" IS NULL OR ("type" = 'transfer' AND "accountId" IS NOT NULL AND "toAccountId" <> "accountId"));
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RecurringTransaction_transfer_accounts_check' AND conrelid = '"RecurringTransaction"'::regclass) THEN
        ALTER TABLE "RecurringTransaction" ADD CONSTRAINT "RecurringTransaction_transfer_accounts_check"
            CHECK ("toAccountId" IS NULL OR ("type" = 'transfer' AND "accountId" IS NOT NULL AND "toAccountId" <> "accountId"));
    END IF;
END
$$;

-- Backfill: one default "Cash" account per user.
INSERT INTO "Account" ("id", "userId", "name", "type", "openingBalance", "archived", "sortOrder", "createdAt", "updatedAt")
SELECT md5('moneypilot:default-account:v1:' || u."id")::uuid::text, u."id", 'Cash', 'cash', 0, false, 0, now(), now()
FROM "User" u
ON CONFLICT DO NOTHING;

-- Backfill: assign every existing transaction that has no account to its user's default account.
-- Joining on the account row skips orphan transactions (no "User", hence no account).
UPDATE "Transaction" t
SET "accountId" = a."id"
FROM "Account" a
WHERE t."accountId" IS NULL
  AND a."userId" = t."userId"
  AND a."id" = md5('moneypilot:default-account:v1:' || t."userId")::uuid::text;
