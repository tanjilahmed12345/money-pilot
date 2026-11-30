/**
 * Pure account rules (T40b), shared by the API and the browser. No server, Prisma or generated
 * client imports: this file must stay safe to bundle for the client and safe to push before the
 * accounts migration has run.
 */
import type { Account, AccountType, TransactionType } from "@/types";
import { md5Utf8, toHex } from "./md5";

/** Account types. Mirrors the `AccountType` enum in the accounts migration. */
export const ACCOUNT_TYPES = ["cash", "mobile_wallet", "bank", "card", "other"] as const satisfies readonly AccountType[];

/**
 * Lenient UUID shape: 8-4-4-4-12 hex digits, any version or variant. The deterministic default
 * account id is an md5 (not a v5 UUID), so `z.uuid()` would reject it. Ownership is verified
 * server-side; this only fixes the shape.
 */
export const ACCOUNT_REF_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function isAccountRef(value: unknown): value is string {
  return typeof value === "string" && ACCOUNT_REF_RE.test(value);
}

/** Name and type of the default account seeded for every user. */
export const DEFAULT_ACCOUNT_NAME = "Cash";
export const DEFAULT_ACCOUNT_TYPE: AccountType = "cash";

const DEFAULT_ACCOUNT_SEED = "moneypilot:default-account:v1:";

/**
 * Deterministic id of a user's default account. Must equal the SQL
 * `md5('moneypilot:default-account:v1:' || userId)::uuid` byte for byte, so the migration
 * backfill, the lazy seed and the client all agree and every seed is idempotent.
 */
export function defaultAccountId(userId: string): string {
  const h = toHex(md5Utf8(DEFAULT_ACCOUNT_SEED + userId));
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ─── Transfer / account field rules ────────────────────────

export interface AccountFieldsInput {
  type: TransactionType;
  accountId?: string | null;
  toAccountId?: string | null;
}

export type AccountFieldsResult =
  | { ok: true }
  | { ok: false; field: "accountId" | "toAccountId"; message: string };

export interface ValidateAccountFieldsOptions {
  /**
   * Accept a transfer with no destination (legacy rows, CSV import). It has no balance effect.
   * A destination that IS given is still checked (needs a source and must differ from it).
   */
  allowIncompleteTransfer?: boolean;
}

/**
 * Validate the account fields of a MERGED transaction state (for a PATCH, stored row plus patch).
 * Null and undefined both mean "not set". Account existence/ownership is not checked here.
 * Ids are compared exactly, like the DB CHECK (`"toAccountId" <> "accountId"`).
 *
 * - transfer: needs a source and a different destination (unless `allowIncompleteTransfer`).
 * - income/expense: must not carry a destination.
 */
export function validateAccountFields(
  input: AccountFieldsInput,
  options: ValidateAccountFieldsOptions = {}
): AccountFieldsResult {
  const from = input.accountId ?? null;
  const to = input.toAccountId ?? null;

  if (input.type !== "transfer") {
    if (to !== null) {
      return { ok: false, field: "toAccountId", message: "Only a transfer can have a destination account" };
    }
    return { ok: true };
  }

  if (to === null) {
    if (options.allowIncompleteTransfer) return { ok: true };
    return { ok: false, field: "toAccountId", message: "A transfer needs a destination account" };
  }
  if (from === null) {
    return { ok: false, field: "accountId", message: "A transfer needs a source account" };
  }
  if (from === to) {
    return { ok: false, field: "toAccountId", message: "A transfer needs two different accounts" };
  }
  return { ok: true };
}

// ─── Default account resolution ────────────────────────────

type AccountOrderFields = Pick<Account, "id" | "archived" | "sortOrder" | "createdAt">;

/** Order accounts by (sortOrder, createdAt, id); the id tie-break keeps it deterministic. */
export function compareAccounts(a: AccountOrderFields, b: AccountOrderFields): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  const ta = Date.parse(a.createdAt);
  const tb = Date.parse(b.createdAt);
  // An unparseable createdAt sorts last instead of poisoning the comparison with NaN.
  const na = Number.isNaN(ta) ? Infinity : ta;
  const nb = Number.isNaN(tb) ? Infinity : tb;
  if (na !== nb) return na < nb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The default account: first non-archived account by (sortOrder, createdAt). Null if none. */
export function resolveDefaultAccount<T extends AccountOrderFields>(accounts: readonly T[]): T | null {
  let best: T | null = null;
  for (const a of accounts) {
    if (a.archived) continue;
    if (best === null || compareAccounts(a, best) < 0) best = a;
  }
  return best;
}

/**
 * Account a row belongs to at read time: its own account when that account exists (archived
 * accounts keep their history), otherwise the default account. Null when neither exists.
 */
export function resolveAccountId(
  accountId: string | null | undefined,
  accounts: readonly AccountOrderFields[]
): string | null {
  if (accountId != null && accounts.some((a) => a.id === accountId)) return accountId;
  return resolveDefaultAccount(accounts)?.id ?? null;
}
