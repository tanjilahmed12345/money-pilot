# Database runbook (owner)

Migrations are the only way the schema changes. Do not use `prisma db push`.
Run every command from the repo root.

Migrations in `prisma/migrations`, in order:

1. `20260401140940`
2. `20260401152149_y`
3. `20261130120000_add_lend_borrow` (adds the `LendBorrowTransaction` table and `LendBorrowType` enum)
4. `20261130130000_auth_hardening` (adds `User.tokenVersion` and the `RateLimit` table with its index)
5. `20261130140000_category_composite_pk` (Category primary key `(id)` -> `(userId, id)`; idempotent, safe to re-run, no data change)
6. `20261201100000_user_relations_indexes` (T23: foreign keys to `User` with `ON DELETE CASCADE` on the 12 user-owned tables, user-scoped indexes, a `lower("email")` index; idempotent, deletes no data)

Migrations 3 and 4 are idempotent (`IF NOT EXISTS`, guarded enum), so they are safe if the
live DB already has these objects from an earlier `db push`. Migration 4 only adds a column
with a constant default and a new table: no table rewrite, no long lock.

Until migration 4 runs, the app keeps working: session checks treat `tokenVersion` as 0
(logout then cannot revoke other sessions) and rate limiting fails open (a server log line
`[rate-limit] failing open` appears). Run it soon after the deploy to get both protections.

Until migration 5 runs, users who register after the first one get no stored default
categories (the app shows the defaults instead, as before), and `/api/reset` and
`/api/categories/reset` return 409 (they roll back, so no data is lost). After it runs, those
users get real categories on their next load.

Migration 6 is safe to run before or after the code deploy: it adds no column and changes no
column, so every INSERT and SELECT the app issues is identical on the old and new schema. It
only adds foreign keys and indexes, and drops indexes the app does not query. Nothing in the
app depends on it, so there is no required order.

## Migration 6 (T23): orphan check and what to do

Before this migration there were no foreign keys, so a row could exist whose `userId` has no
matching `User` (an orphan). The migration never deletes data. It adds each foreign key as
`NOT VALID` first (enforced for new and changed rows, not checked against old rows), then tries
`VALIDATE CONSTRAINT`. If orphans exist, the validation for that table fails, a `NOTICE` names
the table, and the migration still succeeds with that one constraint left `NOT VALID`.
`prisma migrate deploy` does not print server notices, so always run the two read-only queries
below after the deploy.

Count orphans per table (read-only):

```
SELECT 'Transaction' AS "table", count(*) AS orphans FROM "Transaction" x WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = x."userId")
UNION ALL SELECT 'Category', count(*) FROM "Category" x WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = x."userId")
UNION ALL SELECT 'Budget', count(*) FROM "Budget" x WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = x."userId")
UNION ALL SELECT 'RecurringTransaction', count(*) FROM "RecurringTransaction" x WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = x."userId")
UNION ALL SELECT 'SavingsGoal', count(*) FROM "SavingsGoal" x WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = x."userId")
UNION ALL SELECT 'Asset', count(*) FROM "Asset" x WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = x."userId")
UNION ALL SELECT 'Liability', count(*) FROM "Liability" x WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = x."userId")
UNION ALL SELECT 'NetWorthSnapshot', count(*) FROM "NetWorthSnapshot" x WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = x."userId")
UNION ALL SELECT 'MerchantMapping', count(*) FROM "MerchantMapping" x WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = x."userId")
UNION ALL SELECT 'Settings', count(*) FROM "Settings" x WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = x."userId")
UNION ALL SELECT 'AiSummary', count(*) FROM "AiSummary" x WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = x."userId")
UNION ALL SELECT 'LendBorrowTransaction', count(*) FROM "LendBorrowTransaction" x WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = x."userId");
```

List any constraint left `NOT VALID` (read-only; expected: no rows):

```
SELECT conrelid::regclass AS "table", conname FROM pg_constraint WHERE contype = 'f' AND NOT convalidated;
```

Run these with `psql "$DATABASE_URL"` (or your provider's SQL console).

To look at a table's orphans before deciding (read-only; replace `Transaction` with the table
named in the counts):

```
SELECT * FROM "Transaction" x WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = x."userId") LIMIT 20;
```

To delete them (only after the Step 0 backup), then validate that table's constraint:

```
DELETE FROM "Transaction" x WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = x."userId");
ALTER TABLE "Transaction" VALIDATE CONSTRAINT "Transaction_userId_fkey";
```

Migration 6 holds its locks until it commits, so reads of Transaction, Category and
LendBorrowTransaction pause briefly while it runs. Run it at a quiet time. It gives up after
5 seconds if another session holds a lock; it then rolls back cleanly, so just run it again.

All counts 0 and no rows from the second query: nothing to do. Otherwise the owner decides,
per table, whether the orphans are junk (delete them after a backup) or belong to a user that
was removed by hand. Orphans are harmless to the app (every query is scoped by the session's
`userId`, so nobody can read them), and a `NOT VALID` constraint still rejects new orphan rows
and still cascades deletes. Once the orphans are dealt with, validate the constraint (it does
not block reads or writes):

```
ALTER TABLE "Transaction" VALIDATE CONSTRAINT "Transaction_userId_fkey";
```

(or re-run the migration file's SQL; it is idempotent and validates anything still `NOT VALID`).

What the migration changes besides the keys: new `Transaction_userId_date_idx` and
`LendBorrowTransaction_userId_date_idx` (the app's list queries are `WHERE "userId" = ...
ORDER BY "date" DESC`), new `User_email_lower_idx` on `lower("email")` for login and register,
and dropped `Transaction_userId_idx`, `Transaction_date_idx`, `Transaction_category_idx`,
`Transaction_type_idx`, `Category_userId_idx` (the primary key `("userId", "id")` already leads
with `userId`), `LendBorrowTransaction_userId_idx` and `LendBorrowTransaction_person_idx`.
`User_email_lower_idx` exists only in SQL (Prisma cannot express it); Prisma ignores it, so the
drift check below stays empty. Index builds block writes to that one table for the build (tiny
tables, well under a second); adding a foreign key takes a brief lock on the table and `User`.
Deleting a user now deletes all of that user's rows in the 12 tables.

## Step 0. Back up first

Before any `resolve` or `deploy`, take a backup and confirm it exists:

- a provider snapshot (confirm it shows as completed in the provider dashboard), or
- `pg_dump "$DATABASE_URL" > backup.sql` (confirm the file is not empty: `ls -l backup.sql`).

Do not continue without a backup. Do not commit `backup.sql`.

## Step 1. Point the shell at the live database

```
export DATABASE_URL='postgresql://USER:PASSWORD@HOST:5432/DBNAME'
```

Warning: `prisma.config.ts` loads `.env` through dotenv. If you forget the
`export` (or open a new terminal), Prisma silently uses whatever `.env` points
to, which may not be the live database. The export only lasts for this terminal
session. Never paste the URL into files or chat.

## Step 2. Check state

```
npx prisma migrate status
```

Read the host and database name printed at the top. If they are not the live
database, STOP and fix `DATABASE_URL` before going further.

Then act on what it says:

- "Database schema is up to date!" / nothing pending: you are done.
- Only migrations from `20261130120000_add_lend_borrow` onward pending: go to Step 3a.
- No `_prisma_migrations` table, or `20260401140940` / `20260401152149_y`
  reported as not applied: the DB was probably built with `db push`. Go to Step 3b.
- A migration is reported as **failed**: STOP and ask the developer.
- The DB has migrations that are **missing locally**: STOP and ask the developer.
- Anything else you do not recognise: STOP and ask the developer.

## Step 3a. Normal case

```
npx prisma migrate deploy
```

If it fails with **P3005 "The database schema is not empty"**: STOP and ask the
developer. Do not baseline blindly; go to Step 3b only if the developer says so.

## Step 3b. Baseline case (DB was built with `db push`)

First run this check. It is **read-only**: it compares the live DB to
`schema.prisma` and prints SQL, it does not change anything.

```
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script --exit-code
```

- Output is empty ("This is an empty migration.", exit code 0), or it contains
  only statements about `LendBorrowTransaction` / `LendBorrowType`, the `RateLimit`
  table, the `User.tokenVersion` column, the foreign keys to `User`, or the index changes
  listed under Migration 6: the DB
  matches migrations 1 and 2. Continue below.
- Output contains anything else (other tables, columns, indexes, enums): drift
  found. STOP and ask the developer. Do not run `resolve` or `deploy`.

Baseline: mark the two old migrations as applied without running them, then deploy:

```
npx prisma migrate resolve --applied 20260401140940
npx prisma migrate resolve --applied 20260401152149_y
npx prisma migrate deploy
```

If any of these commands errors: STOP and ask the developer.

## Step 4. Verify

```
npx prisma migrate status
```

Expected: "Database schema is up to date!"

Then the read-only drift check again (expected: "This is an empty migration.", exit code 0):

```
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script --exit-code
```

Then load the app and open the Lend & Borrow page. `/api/data` must return 200.

## Never run against the live database

`npx prisma migrate dev` and `npm run db:migrate` are for a local dev database
only. Never run them with the live `DATABASE_URL`: when they detect drift or
history problems they can offer to **reset the database**, which deletes all data.

Other scripts: `npm run db:status` = `prisma migrate status`,
`npm run db:deploy` = `prisma migrate deploy`.

## Rollback

Migrations 3 to 5 only add objects, so leave them in place. Migration 6 only adds foreign
keys and indexes and drops indexes; the rollback SQL is in the header comment of its
`migration.sql` (nothing needs it to read the data). If something looks
wrong, make sure you have a backup, then STOP and ask the developer.
