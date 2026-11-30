# Database runbook (owner)

Migrations are the only way the schema changes. Do not use `prisma db push`.
Run every command from the repo root.

Migrations in `prisma/migrations`, in order:

1. `20260401140940`
2. `20260401152149_y`
3. `20261130120000_add_lend_borrow` (adds the `LendBorrowTransaction` table and `LendBorrowType` enum)
4. `20261130130000_auth_hardening` (adds `User.tokenVersion` and the `RateLimit` table with its index)
5. `20261130140000_category_composite_pk` (Category primary key `(id)` -> `(userId, id)`; idempotent, safe to re-run, no data change)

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
- Only `20261130120000_add_lend_borrow` and/or `20261130130000_auth_hardening` pending: go to Step 3a.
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
  table, or the `User.tokenVersion` column: the DB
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

The migration only adds objects, so leave it in place. If something looks
wrong, make sure you have a backup, then STOP and ask the developer.
