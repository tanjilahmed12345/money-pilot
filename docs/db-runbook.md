# Database runbook (owner)

Migrations are the only way the schema changes. Do not use `prisma db push`.
Run every command from the repo root.

## Owner checklist: migrations 1 to 7 all pending

Follow this in order. Every step below names the section with the exact commands. STOP at the
first thing that does not match what is written, and send the output to the developer.

1. Backup (Step 0). Confirm the snapshot or `backup.sql` exists.
2. Point the shell at the live database (Step 1), then `npx prisma migrate status` (Step 2). Check
   that the host and database name printed at the top are the live ones.
3. Only if Step 2 says the DB was built with `db push` (no `_prisma_migrations` table, or the first two
   migrations not applied): do the baseline (Step 3b). Otherwise skip this step.
4. `npx prisma migrate deploy` (Step 3a). It applies migrations 1 to 7 in order. If it errors, STOP:
   do not run it again (a failed migration is recorded and the next deploy fails with P3009).
5. `npx prisma migrate status`. Expected: "Database schema is up to date!"
6. Migration 6 orphan queries (section "Migration 6 (T23)"). They run AFTER the deploy, because the
   deploy cannot print the notice. Expected: all counts 0 and no `NOT VALID` constraint rows.
7. Migration 7 verify queries (section "Migration 7 (T40a)"). Expected: the results written there.
   Migration 7 skips orphan transactions, so a non-zero orphan count from step 6 shows up there
   as the same number of `Transaction` rows with a NULL `accountId` and no user.
8. Drift check (Step 4):
   `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script --exit-code`.
   Expected: "This is an empty migration." (exit 0) if the `schema.prisma` change of T40a is already
   deployed; otherwise EXACTLY the interim diff listed under "Two-stage rollout and the interim
   drift check" (exit 2) and nothing else.
9. Tell the developer the results. The `schema.prisma` change and the accounts code are pushed only
   after that confirmation.

Migrations in `prisma/migrations`, in order:

1. `20260401140940`
2. `20260401152149_y`
3. `20261130120000_add_lend_borrow` (adds the `LendBorrowTransaction` table and `LendBorrowType` enum)
4. `20261130130000_auth_hardening` (adds `User.tokenVersion` and the `RateLimit` table with its index)
5. `20261130140000_category_composite_pk` (Category primary key `(id)` -> `(userId, id)`; idempotent, safe to re-run, no data change)
6. `20261201100000_user_relations_indexes` (T23: foreign keys to `User` with `ON DELETE CASCADE` on the 12 user-owned tables, user-scoped indexes, a `lower("email")` index; idempotent, deletes no data)
7. `20261202100000_accounts` (T40a: `Account` table and `AccountType` enum, nullable `accountId` / `toAccountId` on `Transaction` and `RecurringTransaction`, foreign keys, transfer CHECK constraints, one default "Cash" account per user and every existing transaction assigned to it; idempotent, deletes no data)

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
5 seconds if another session holds a lock and rolls back its own changes. If `migrate deploy`
errors on this migration (e.g. a lock timeout), STOP, do not re-run it (Prisma records the
migration as failed and the next deploy fails with P3009), and send the error to the developer,
who will run `npx prisma migrate resolve --rolled-back 20261201100000_user_relations_indexes`.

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

## Migration 7 (T40a): accounts

Spec: `docs/specs/accounts.md`. Migration 7 is additive and the deployed app does not use it yet, so
**run it any time after the push; the app keeps working exactly as before, before and after.** The
accounts feature itself ships later (see "Two-stage rollout").

What it does, all in one transaction (it gives up after 5 seconds if another session holds a lock
and rolls back its own changes):

- creates the `AccountType` enum (`cash`, `mobile_wallet`, `bank`, `card`, `other`) and the `Account`
  table (unique `(userId, name)`, index on `userId`, foreign key to `User` with `ON DELETE CASCADE`);
- adds nullable `accountId` and `toAccountId` (no default, so no table rewrite) to `Transaction` and
  `RecurringTransaction`, with foreign keys to `Account` using `ON DELETE NO ACTION`
  (`NO ACTION`, not `RESTRICT`, so deleting a user still cascades), and index `Transaction_accountId_idx`;
- adds CHECK constraints `Transaction_transfer_accounts_check` and
  `RecurringTransaction_transfer_accounts_check`:
  `("toAccountId" IS NULL OR ("type" = 'transfer' AND "accountId" IS NOT NULL AND "toAccountId" <> "accountId"))`,
  i.e. a `toAccountId` is only allowed on a `transfer` that also has a source `accountId` different
  from it. Prisma ignores CHECK constraints, so the drift check below is not affected;
- inserts one `Account` named "Cash" (type `cash`, opening balance 0) per user, with the
  deterministic id `md5('moneypilot:default-account:v1:' || userId)::uuid`, and sets `accountId` on
  every existing `Transaction` whose user exists. It does not touch `updatedAt`. Orphan transactions
  (user missing, see Migration 6) and all `RecurringTransaction` rows keep `accountId` NULL; the app
  treats NULL as "the user's default account".

Quiet time: the `ALTER TABLE` statements hold a brief exclusive lock on `Transaction` and
`RecurringTransaction`, and the backfill `UPDATE` locks the transaction rows it changes, until the
migration commits. Run it when nobody is using the app. If `migrate deploy` errors on this
migration (e.g. a lock timeout), STOP, do not re-run it (Prisma records the migration as failed
and the next deploy fails with P3009), and send the error to the developer, who will run
`npx prisma migrate resolve --rolled-back 20261202100000_accounts`. Do not re-run its SQL by hand
after the accounts code is live: it would re-create the default "Cash" account for any user who
deleted it (`prisma migrate deploy` itself never re-runs an applied migration).

Migration 7 skips orphans: a `Transaction` whose user does not exist (see the Migration 6 orphan
queries) gets no account and keeps `accountId` NULL.

### Verify (read-only, expected results in comments)

```
-- users without any account (expected: 0)
SELECT count(*) FROM "User" u WHERE NOT EXISTS (SELECT 1 FROM "Account" a WHERE a."userId" = u."id");

-- accounts vs users (expected: equal)
SELECT (SELECT count(*) FROM "Account") AS accounts, (SELECT count(*) FROM "User") AS users;

-- transactions with a NULL accountId whose user exists (expected: 0)
SELECT count(*) FROM "Transaction" t
 WHERE t."accountId" IS NULL AND EXISTS (SELECT 1 FROM "User" u WHERE u."id" = t."userId");

-- transactions with a NULL accountId and no user = the orphans counted for Migration 6
-- (expected: the same number as the Transaction row of the Migration 6 orphan query, usually 0)
SELECT count(*) FROM "Transaction" t
 WHERE t."accountId" IS NULL AND NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = t."userId");

-- the 4 foreign keys and 2 CHECK constraints exist and are validated (expected: 6 rows, all true)
SELECT conrelid::regclass AS "table", conname, convalidated FROM pg_constraint
 WHERE conname IN ('Transaction_accountId_fkey', 'Transaction_toAccountId_fkey',
                   'RecurringTransaction_accountId_fkey', 'RecurringTransaction_toAccountId_fkey',
                   'Transaction_transfer_accounts_check', 'RecurringTransaction_transfer_accounts_check');
```

### Two-stage rollout and the interim drift check

The generated Prisma client selects every column in `schema.prisma`, so code (and `schema.prisma`)
that knows `accountId` would fail on every transaction read and write against a database that has
not run Migration 7. Therefore:

1. The migration folder and this runbook are pushed first. `prisma/schema.prisma` and all accounts
   code are held back, so the deployed app is unchanged.
2. The owner takes a backup (Step 0), runs `npx prisma migrate deploy`, runs the verify queries above and
   confirms.
3. Only then is the `schema.prisma` change and the accounts code pushed.

Between steps 2 and 3 `schema.prisma` still describes the old schema, so the read-only drift check
from Step 4 is **not** empty. The expected output (and nothing else) is exactly this, exit code 2:

```
-- DropForeignKey
ALTER TABLE "Account" DROP CONSTRAINT "Account_userId_fkey";
-- DropForeignKey
ALTER TABLE "RecurringTransaction" DROP CONSTRAINT "RecurringTransaction_accountId_fkey";
-- DropForeignKey
ALTER TABLE "RecurringTransaction" DROP CONSTRAINT "RecurringTransaction_toAccountId_fkey";
-- DropForeignKey
ALTER TABLE "Transaction" DROP CONSTRAINT "Transaction_accountId_fkey";
-- DropForeignKey
ALTER TABLE "Transaction" DROP CONSTRAINT "Transaction_toAccountId_fkey";
-- DropIndex
DROP INDEX "Transaction_accountId_idx";
-- AlterTable
ALTER TABLE "RecurringTransaction" DROP COLUMN "accountId",
DROP COLUMN "toAccountId";
-- AlterTable
ALTER TABLE "Transaction" DROP COLUMN "accountId",
DROP COLUMN "toAccountId";
-- DropTable
DROP TABLE "Account";
-- DropEnum
DROP TYPE "AccountType";
```

These are only the Account objects and four columns that the old `schema.prisma` does not know yet.
Never run that SQL. Any other statement, or a missing one: STOP and ask the developer. Once the
`schema.prisma` change is deployed, the drift check must print "This is an empty migration." (exit
code 0).

Until the accounts code is deployed, rows the old code writes keep `accountId` NULL and users who
register after the migration have no account. Both are expected: the accounts code resolves NULL to
the default account and creates the default account on first load.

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

If it fails with **P3009** ("migrate found failed migrations"): a migration failed earlier and is
recorded as failed. STOP and ask the developer. Do not run `migrate deploy` again, and do not run
`migrate resolve` yourself; the developer decides (usually
`npx prisma migrate resolve --rolled-back <migration name>`, then a new deploy).

Any other error from `migrate deploy` (including a lock timeout on migration 6 or 7): STOP and ask
the developer, with the full error text. Do not re-run it. A migration that fails rolls back its own
changes, but Prisma records it as failed.

## Step 3b. Baseline case (DB was built with `db push`)

First run this check. It is **read-only**: it compares the live DB to
`schema.prisma` and prints SQL, it does not change anything.

```
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script --exit-code
```

- Output is empty ("This is an empty migration.", exit code 0), or it contains
  only statements about `LendBorrowTransaction` / `LendBorrowType`, the `RateLimit`
  table, the `User.tokenVersion` column, the foreign keys to `User`, or the index changes
  listed under Migration 6, or (only after the T40a `schema.prisma` change has landed; before
  that `schema.prisma` does not mention them and they never appear here) the Migration 7 objects
  (the `Account` table and `AccountType` enum with their keys and indexes,
  `Transaction_accountId_idx`, and the `accountId` / `toAccountId` columns and foreign keys on
  `Transaction` and `RecurringTransaction`): the DB matches migrations 1 and 2. Continue below.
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

Then the read-only drift check again (expected: "This is an empty migration.", exit code 0, once the
T40a `schema.prisma` change is deployed; see the two cases right below the command):

```
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script --exit-code
```

Which result is expected depends on whether the T40a `schema.prisma` change is deployed:

- `schema.prisma` change deployed: "This is an empty migration." (exit code 0), nothing else.
- `schema.prisma` change NOT deployed yet (Migration 7 has run, `schema.prisma` is still the old
  one): exactly the interim diff listed under "Two-stage rollout and the interim drift check"
  (exit code 2), and nothing else. That is correct and not drift.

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
`migration.sql` (nothing needs it to read the data). Migration 7 only adds objects: to roll back
the accounts feature, redeploy the previous code and leave the Migration 7 objects in place (the old
code ignores them). Dropping them (rollback SQL in the header comment of its `migration.sql`)
loses every account and every transaction's account assignment, so only do it after a backup and
when told to. If something looks wrong, make sure you have a backup, then STOP and ask the
developer.
