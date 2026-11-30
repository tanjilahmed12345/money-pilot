# Accounts / wallets (T40)

Status: planned 2026-12-01. Tasks: T40a to T40n in `docs/tasks.md`.

## Goal

Users in Bangladesh keep money in Cash, bKash, Nagad, Rocket, banks and cards. Add named accounts with a
per-account balance and transfers between accounts. Today `balance = income - expense` over all rows and the
form's "Transfer" type has no account concept (transfers are simply ignored in totals).

## Scope and non-goals

In scope: Account CRUD (archive instead of delete when used), `accountId` on transactions and recurring items,
transfers between two accounts, balances (account page, dashboard, total), account picker in the transaction,
recurring, lend/borrow and CSV import forms, an account filter on the transactions list, default "Cash" account
and backfill.

Non-goals (v1): per-account currency (currency stays the global `Settings.currency`), transfer fees as a field
(record the fee as a separate expense on the source account), balance "as of date", account-level reports or
budgets, linking accounts to Net Worth assets, reconciliation, bank sync, a CSV destination-account picker for
transfers.

## Requirements traceability

| Requirement | Design |
|---|---|
| Per-account balance | Derived, never stored: pure `computeAccountBalances` over store transactions |
| Transfers | ONE transaction row, `type=transfer`, `accountId` (from) + `toAccountId` (to) |
| Works before the manual migration | Split rollout: migration pushed alone first, code only after owner confirms (see Rollout) |
| Money stays Float, no new deps | Float columns; balances summed in integer paisa then rounded to 2 dp; no packages |
| userId scoping, strict zod, mutate rollback | Same patterns as every other route and slice; account refs verified against the user's own accounts |
| Existing data migrates | Backfill one default "Cash" account per user, assign all existing transactions |
| CSV, recurring, lend/borrow, demo, reports, anomaly keep working | See "Compatibility" |

## Data model

```prisma
enum AccountType { cash mobile_wallet bank card other }

model Account {
  id             String      @id @default(uuid())
  userId         String
  user           User        @relation(fields: [userId], references: [id], onDelete: Cascade)
  name           String
  type           AccountType
  openingBalance Float       @default(0)   // may be negative (card debt)
  archived       Boolean     @default(false)
  sortOrder      Int         @default(0)
  createdAt      DateTime    @default(now())
  updatedAt      DateTime    @updatedAt
  @@unique([userId, name])
  @@index([userId])
}
// Transaction and RecurringTransaction each gain:
//   accountId   String?   -> Account(id) ON DELETE NO ACTION
//   toAccountId String?   -> Account(id) ON DELETE NO ACTION
// Transaction also gets @@index([accountId]) (FK check on account delete).
```

Decisions:

- **Transfer = one row.** Atomic by construction (no pair to desync, edit and delete touch one row), keeps the
  existing `type: "transfer"` that analytics, anomaly detection and `getMonthlyData` already exclude from
  income/expense. Two linked rows (lend/borrow style) would need a direction field, a cascade rule, and double
  rows in every list; its one advantage (asymmetric amounts for fees) is a non-goal. Balance effect:
  `from -= amount`, `to += amount`.
- **Incomplete legacy transfers** (no `toAccountId`, e.g. pre-existing rows and demo data) have NO balance
  effect, so "total balance after migration" equals the old `income - expense` for migrated users. The list
  shows them as "Transfer (no destination)"; editing one requires picking both accounts.
- **FK action is NO ACTION, not RESTRICT or SET NULL.** RESTRICT is checked immediately and can break
  `DELETE User` cascades (Account rows may be removed before Transaction rows); NO ACTION is checked at
  statement end so the cascade works; SET NULL would silently orphan history. Must be tested (user delete).
- **Nullable `accountId`** because (a) rows written by the old code between migration and code deploy are null,
  (b) rollback safety. Rule: null or unknown account id resolves to the user's default account at read time;
  the server also fills the default on every create when the client omits it.
- **Default account** = first non-archived account by `(sortOrder, createdAt)`. No settings column (avoids a
  second schema change). Seeded id is deterministic: `md5('moneypilot:default-account:v1:' || userId)::uuid`
  in SQL and the same string hashed in TS, so migration backfill, lazy seed and re-runs are idempotent
  (`ON CONFLICT DO NOTHING` / `createMany skipDuplicates`). It is not a v5 UUID, so account refs use a lenient
  UUID-shape regex (`accountRef`), never `z.uuid()`; ownership is verified server-side anyway.
- Lend/borrow gets NO new column: the account lives on the paired Transaction (deterministic id already links
  them).
- DB CHECK `("toAccountId" IS NULL OR ("type" = 'transfer' AND "accountId" IS NOT NULL AND "toAccountId" <> "accountId"))` as defence in
  depth (Prisma ignores CHECKs, so the drift check stays empty).

## Balance computation

Client-side, derived, in `src/lib/account-balance.ts` (pure, browser-safe, shared by tests):

```
balance(a) = opening(a) + sum(income to a) - sum(expense from a) - sum(transfers out of a) + sum(transfers into a)
```

Each term is converted to integer paisa (`Math.round(x * 100)`), summed, divided by 100, so drift cannot
accumulate. The store already holds every transaction and an optimistic add/edit/delete updates balances for
free, with no delta bookkeeping or stored-balance drift (a stored balance column would need atomic deltas like
savings goals and would still drift on edits). Total balance = sum over non-archived accounts. If the user has
no active account (all archived), the UI falls back to the legacy `income - expense`. Server-side balances are
not exposed (YAGNI); the shared pure function is the single definition.

## API

All routes: `requireAuth`, `where userId`, `parseJson` + strict zod, `handlePrismaError`.

- `GET /api/data` additionally returns `accounts` (ordered `sortOrder, createdAt`) and seeds the default account
  when the user has none (lazy, like categories; also covers users who register after the migration).
- `GET|POST /api/accounts`; `PATCH|DELETE /api/accounts/:id`.
  Create `{id?, name, type, openingBalance?, sortOrder?}` (sortOrder defaults to max+1). Update: partial of the
  same plus `archived`; at least one field. Name unique per user (409 on clash, archived names count).
  DELETE: 409 `{error}` if any transaction or recurring row references the account (UI offers Archive instead);
  404 if not the user's.
- Transactions: `transactionCreateSchema` / `Update` / import rows gain `accountId?: ref|null`,
  `toAccountId?: ref|null`. Server rules (pure `validateAccountFields`, shared with the client):
  create: omitted `accountId` -> default account; `transfer` requires both, different; non-transfer must not
  carry `toAccountId`. PATCH: read the stored row inside `$transaction`, validate the merged state only when
  type/accountId/toAccountId are in the patch (editing a title on a legacy incomplete transfer still works).
  Any account id the request names must belong to the user (one `count` query, else 400 with path
  `accountId`); archived accounts cannot be newly assigned (unchanged value tolerated on edit).
  Import: per-row `accountId` set from the picker; transfer rows without destination are accepted (legacy
  semantics) and the UI warns.
- Recurring: create/update accept `accountId`, `toAccountId`; `applyRecurring` copies them onto occurrences,
  using the default account when the stored one is archived/missing.
- Lend/borrow: create/update accept optional `accountId`, applied to the paired Transaction (patch only when
  given). The page reads the account from the paired transaction.
- `/api/reset`: deletes transactions and recurring first, then accounts, then re-seeds the default account in
  the same `$transaction`; client re-hydrates accounts after success.
- Client `api.ts` import mapper must forward `accountId`/`toAccountId` (it whitelists fields).

## UI

- New `/accounts` page (sidebar "Accounts"; T41 regroups nav later): list with balance, type icon, create/edit
  modal (name, type, opening balance), archive/unarchive, delete only when unreferenced, up/down reorder
  (two PATCHes). Archiving a non-zero account shows a confirm ("its balance will leave the total").
  Rationale for a page over Settings: balances are viewed daily; Settings stays preferences.
- `AccountSelect` shared component; TransactionForm: account picker (default preselected), Transfer shows
  From and To pickers, hides Category (stores `cat-others`), edit prefills. Recurring form and page, lend/borrow
  form: optional picker. CSV import preview: one "Import into account" picker (default preselected) plus a
  count of transfer rows that will not move money.
- Transactions list: row shows account chip (transfer: "bKash -> Cash"); `FilterState.accountId`
  ("" = all) matches resolved from OR to account.
- Dashboard: "Total Balance" card = sum of active account balances; new `AccountBalances` card listing each
  active account with balance, linking to `/accounts`.
- If `accounts` is empty (seed failed), pickers hide and the legacy total is used.

## Migration SQL outline (`prisma/migrations/<ts>_accounts/migration.sql`, idempotent, additive only)

```
SET LOCAL lock_timeout = '5s';
DO $$ BEGIN CREATE TYPE "AccountType" AS ENUM (...); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE IF NOT EXISTS "Account" (... PK, UNIQUE(userId,name), INDEX(userId));
ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey" ... ON DELETE CASCADE;   -- guarded by pg_constraint lookup
ALTER TABLE "Transaction"          ADD COLUMN IF NOT EXISTS "accountId" TEXT, ADD COLUMN IF NOT EXISTS "toAccountId" TEXT;
ALTER TABLE "RecurringTransaction" ADD COLUMN IF NOT EXISTS "accountId" TEXT, ADD COLUMN IF NOT EXISTS "toAccountId" TEXT;
-- FKs (NO ACTION / ON UPDATE CASCADE), each guarded; CREATE INDEX IF NOT EXISTS "Transaction_accountId_idx";
-- Backfill:
INSERT INTO "Account" (id,"userId",name,type,"openingBalance",archived,"sortOrder","createdAt","updatedAt")
  SELECT md5('moneypilot:default-account:v1:' || u.id)::uuid::text, u.id, 'Cash', 'cash', 0, false, 0, now(), now()
  FROM "User" u ON CONFLICT DO NOTHING;
UPDATE "Transaction" t SET "accountId" = a.id FROM "Account" a
  WHERE t."accountId" IS NULL AND a."userId" = t."userId" AND a.id = md5('moneypilot:default-account:v1:' || t."userId")::uuid::text;
-- CHECK constraint (guarded). Rollback SQL goes in the header comment.
```

New columns are nullable with no DEFAULT: metadata-only, no table rewrite. The UPDATE joins on the account row, so
orphan transactions (no User) are skipped and cannot violate the FK. The backfill UPDATE does not touch
`updatedAt`. Run at a quiet time (row locks for the UPDATE). Column/enum/default styles must match what
`prisma migrate diff --from-empty` emits so the runbook drift check is empty after the code lands.

## Rollout under the manual-migration constraint

**Chosen: two-stage push (migration first, inert; code after the owner confirms).** Not the P2021/P2022 degrade
option.

Why not degrade: the generated Prisma client selects every scalar column, so once `Transaction.accountId` is in
`schema.prisma`, EVERY Transaction read and write (`/api/data`, transactions, import, recurring apply,
lend/borrow server, 12+ call sites) throws P2022 on an unmigrated DB, including `create` (RETURNING). Degrading
means a probe plus a legacy `select` shape threaded through all those sites, any missed site 500s the core
screen, and it is permanent code for a one-time event. It also contradicts the standing rule in `CLAUDE.md`
(push code that depends on a migration only after the owner confirms). Cost of the chosen path: the feature is
not live until the owner runs the migration, which is acceptable for a single-owner app.

Steps:
1. T40a commits the migration and the runbook entry ("Migration 7") and edits `schema.prisma` locally for the
   drift check. Push ONLY `prisma/migrations/<ts>_accounts/` and `docs/db-runbook.md`; hold the `schema.prisma`
   change with the code. The deployed generated client is unchanged, so production behaviour is identical.
   The migration is additive: old code keeps working after it runs (to be proven on pglite, see Testing).
2. Owner: backup, `npx prisma migrate deploy`, verification queries from the runbook, confirms. Until PR2,
   `migrate diff` against the old schema shows exactly the Account objects and four columns; the runbook lists
   this expected diff and says to stop on anything else.
3. Code tasks T40b onward are pushed after confirmation, server tasks before UI tasks (the added `accounts` and
   `accountId` fields are additive; the old client ignores them).
4. Between migration and code deploy the old code inserts null-account rows and new users have no account;
   read-time null-to-default resolution and the lazy seed cover both. No second backfill needed.
5. Safety net (cheap): `/api/data` and `handlePrismaError` log a one-line hint on P2021/P2022 ("accounts
   migration not applied: see docs/db-runbook.md Migration 7") so a premature deploy is diagnosable.
6. Rollback: redeploy the previous code; leave the additive objects in place (rollback SQL in the migration
   header, needs a backup first).

## Compatibility

- CSV import: `Import into account` picker adds `accountId` to every row; `csv-import.ts` row model unchanged,
  the page attaches the id at submit. Transfer rows warn.
- Recurring and lend/borrow: optional account, falling back to default (see API).
- Demo data (T31): demo rows carry no account (server import assigns the default); its two transfer rows import
  as incomplete transfers (no balance effect, neutral label). `selectDemoRows` and removal unaffected.
- Reports, analytics, anomaly, calendar: derive from `type`; transfers remain excluded. Regression tests assert
  that transfers with both accounts do not change income/expense, monthly data or anomalies.
- Clear-all-transactions keeps accounts; Reset all removes and re-seeds them.

## Edge cases

- Delete an account with transactions: not allowed (409); Archive. Archived accounts keep history, drop out of
  pickers and the total, and can be unarchived.
- Archive/delete the last active account: allowed; the UI falls back to legacy total; the next load re-seeds
  "Cash" only when the user has no accounts at all (including archived).
- Transfer to self, to an archived account, with one side missing: 400 on create.
- Type change transfer -> expense/income: client sends `toAccountId: null`; server rejects a non-transfer row
  carrying `toAccountId` (and the DB CHECK backs it up).
- Editing opening balance rewrites the whole balance history by design (no as-of date).
- Lend/borrow paired transactions stay read-only on the Transactions page; their account is edited on the
  Lend & Borrow page.
- Currency is global; a USD-denominated bank account is out of scope (needs a currency column later).
- Credit card = account of type `card`, expenses push the balance negative; not linked to Net Worth
  liabilities in v1.
- Concurrent lazy seeds converge on the deterministic id.
- Amounts still lack server-side 2 dp enforcement (T37); balances round at the end so display is stable.

## Testing strategy

- Unit (Vitest, committed, next to code): `account-rules` (transfer validation, ref shape), `account-balance`
  (opening, income/expense, transfers both ways, incomplete transfer ignored, null/unknown account resolves to
  default, archived excluded from total, float cases like 0.1+0.2 and 1e12, many small amounts), zod schemas
  (strict, no userId, bad ids), route tests with mocked Prisma in the style of existing `*.test.ts` (ownership
  check, default fill, 409 delete, PATCH merge validation, scoping by `session.userId`), store slice tests for
  optimistic add/update/archive/delete and rollback, mass-assignment and client-payload tests extended.
- DB-level (not committed: `pglite` and `pglite-socket` are not in `package.json`, and no new dependencies are
  allowed): run from a scratchpad copy of the pglite-socket server (`PGlite.create()` plus `PGLiteSocketServer`
  on 127.0.0.1:<port>), Prisma via `PrismaPg` with a 1-connection pool (`max: 1`) because the socket server
  serves one connection at a time. Apply migrations 1 to 6, seed legacy users and transactions, then:
  (1) apply the new migration, assert default accounts, all transactions assigned, orphans skipped;
  (2) apply it again, assert no change (idempotent); (3) run the old column-set INSERT/SELECT against the
  migrated DB (old code compatibility); (4) delete a user with accounts and transactions (NO ACTION cascade);
  (5) delete a referenced account fails, unreferenced succeeds; (6) CHECK rejects bad transfer rows;
  (7) drive the real route handlers (accounts CRUD, transactions create/patch/import, recurring apply,
  lend/borrow, reset, `/api/data` seeding) against the DB. Record command output in the task notes. Note: a
  1-connection pool serialises requests, so true race behaviour (concurrent seeds) is covered by reasoning
  (deterministic id plus `ON CONFLICT`), not by the harness.
- Before handover: `npm run typecheck`, `lint`, `test`, `build` per `CLAUDE.md`.

## Risks

- Prisma generated client vs unmigrated DB (mitigated by the split rollout; residual: premature deploy).
- Backfill UPDATE lock time on a large Transaction table (assumption: small; run quietly, `lock_timeout`).
- The CHECK constraint could reject an unexpected write path; mitigated by server validation and pglite tests.
- Behaviour change: Total Balance now includes opening balances.
- Many touch points (12 query sites, 5 forms); mitigated by small ordered tasks and server-before-UI pushes.

## Acceptance criteria (feature)

1. After migration and code, every existing user has one "Cash" account holding all existing transactions and
   Total Balance equals the old income minus expense.
2. A transfer from bKash to Cash lowers bKash and raises Cash by the same amount, changes no income/expense
   total, report, or anomaly.
3. An account with transactions cannot be deleted, only archived.
4. All routes are userId scoped, schemas strict; a foreign account id is rejected with 400.
5. CSV import, recurring, lend/borrow, and demo data work with and without an account chosen.
6. Optimistic failures roll back (store tests) and the migration is idempotent on pglite.
7. Production keeps working at every step of the rollout.

## Open questions (defaults chosen, non-blocking)

1. Default account name: "Cash" (type cash) chosen over "Main"; owner may prefer "Main".
2. Should archived accounts count in Total Balance? Chosen: no, with a confirm on archive.
3. Transfer fee field (bKash cash-out charges): deferred; fee is a separate expense for now.
4. CSV import of transfers: warn only; optional destination picker deferred.
5. Link accounts to Net Worth assets/liabilities: deferred.
