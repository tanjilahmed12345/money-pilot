-- T23: user relations with ON DELETE CASCADE, user-scoped composite indexes, lower("email") index.
--
-- Idempotent (existence-guarded constraints, IF [NOT] EXISTS indexes) and safe to run BEFORE or
-- AFTER the matching code deploy: it adds no column and changes no column, so every INSERT and
-- SELECT the app already issues works unchanged on both the old and the new schema.
--
-- No data is deleted. If rows exist whose "userId" has no matching "User" (orphans), the foreign
-- key cannot be validated: it stays NOT VALID (enforced for new and changed rows, not checked
-- against old rows), a NOTICE names the table, and the migration still succeeds. Count orphans
-- with the read-only query in docs/db-runbook.md, decide what to do with them, then validate
-- the constraint by hand.
--
-- Locks: ADD CONSTRAINT ... NOT VALID takes a short SHARE ROW EXCLUSIVE lock on the table and on
-- "User" and does not scan. VALIDATE CONSTRAINT scans under SHARE UPDATE EXCLUSIVE (reads and
-- writes continue). CREATE INDEX blocks writes to that table for the build; the tables are small.
-- All of this runs in one transaction, so every lock is held until it commits: reads of
-- "Transaction", "Category" and "LendBorrowTransaction" pause for the (sub-second) duration.
-- Run it at a quiet time. If it times out on a lock, it rolls back cleanly; just run it again.
--
-- Rollback (nothing here is needed to read the data; only do this if told to):
--   ALTER TABLE "<Table>" DROP CONSTRAINT "<Table>_userId_fkey";   -- for each of the 12 tables
--   DROP INDEX IF EXISTS "Transaction_userId_date_idx", "LendBorrowTransaction_userId_date_idx",
--                        "User_email_lower_idx";
--   CREATE INDEX IF NOT EXISTS "Transaction_userId_idx" ON "Transaction"("userId");
--   CREATE INDEX IF NOT EXISTS "Transaction_date_idx" ON "Transaction"("date");
--   CREATE INDEX IF NOT EXISTS "Transaction_category_idx" ON "Transaction"("category");
--   CREATE INDEX IF NOT EXISTS "Transaction_type_idx" ON "Transaction"("type");
--   CREATE INDEX IF NOT EXISTS "Category_userId_idx" ON "Category"("userId");
--   CREATE INDEX IF NOT EXISTS "LendBorrowTransaction_userId_idx" ON "LendBorrowTransaction"("userId");
--   CREATE INDEX IF NOT EXISTS "LendBorrowTransaction_person_idx" ON "LendBorrowTransaction"("person");

-- CreateIndex
-- The app's only per-user list queries are WHERE "userId" = $1 ORDER BY "date" DESC
-- (/api/data), so (userId, date) serves them; its leading column also covers plain userId lookups.
-- Fail fast instead of queueing behind a long-running transaction (and blocking others behind us).
SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS "Transaction_userId_date_idx" ON "Transaction"("userId", "date");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LendBorrowTransaction_userId_date_idx" ON "LendBorrowTransaction"("userId", "date");

-- DropIndex
-- Low selectivity or redundant: nothing queries Transaction by date, category or type alone, no
-- query filters LendBorrowTransaction by person, and the Category primary key ("userId", "id")
-- already leads with "userId".
DROP INDEX IF EXISTS "Transaction_userId_idx";
DROP INDEX IF EXISTS "Transaction_date_idx";
DROP INDEX IF EXISTS "Transaction_category_idx";
DROP INDEX IF EXISTS "Transaction_type_idx";
DROP INDEX IF EXISTS "Category_userId_idx";
DROP INDEX IF EXISTS "LendBorrowTransaction_userId_idx";
DROP INDEX IF EXISTS "LendBorrowTransaction_person_idx";

-- CreateIndex
-- Login and register look users up by lower("email") (src/lib/user-queries.ts). Prisma cannot
-- express a functional index, so this one exists only in SQL (noted in schema.prisma).
CREATE INDEX IF NOT EXISTS "User_email_lower_idx" ON "User" (lower("email"));

-- AddForeignKey
-- One DO block = one transaction. Each constraint is added NOT VALID first (works with orphans
-- present), then validated; a failed validation is reported and skipped, never fatal.
DO $$
DECLARE
    tbl text;
    fk_name text;
    is_valid boolean;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'Transaction', 'Category', 'Budget', 'RecurringTransaction', 'SavingsGoal',
        'Asset', 'Liability', 'NetWorthSnapshot', 'MerchantMapping', 'Settings',
        'AiSummary', 'LendBorrowTransaction'
    ]
    LOOP
        fk_name := tbl || '_userId_fkey';

        IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
             WHERE conname = fk_name
               AND conrelid = format('%I', tbl)::regclass
        ) THEN
            EXECUTE format(
                'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("userId") REFERENCES "User"("id") '
                || 'ON DELETE CASCADE ON UPDATE CASCADE NOT VALID',
                tbl, fk_name);
        END IF;

        SELECT convalidated INTO is_valid FROM pg_constraint
         WHERE conname = fk_name AND conrelid = format('%I', tbl)::regclass;

        IF NOT is_valid THEN
            BEGIN
                EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I', tbl, fk_name);
            EXCEPTION
                WHEN foreign_key_violation THEN
                    RAISE NOTICE 'T23: "%" has rows whose "userId" has no matching "User"; constraint "%" left NOT VALID. See docs/db-runbook.md (orphan check).', tbl, fk_name;
            END;
        END IF;
    END LOOP;
END
$$;
