/**
 * Request-body schemas for every API route that accepts client input.
 *
 * Rules (T10):
 * - Every schema is strict: unknown keys (userId, createdAt, updatedAt, ...) are rejected.
 * - Create schemas accept an optional client-generated `id` (the Zustand store creates rows
 *   optimistically with crypto.randomUUID() and later PATCHes/DELETEs by that id).
 * - Update schemas never accept `id`; they are partial and must contain at least one field.
 * - No zod defaults are used: a default would be re-applied by `.partial()` and silently
 *   overwrite stored values on PATCH. Column defaults are left to Prisma/Postgres.
 */
import { z } from "zod";
import {
  AssetType,
  Frequency,
  LendBorrowType,
  LiabilityType,
  RecurringTag,
  TransactionType,
} from "@prisma/client";
import { ACCOUNT_REF_RE, ACCOUNT_TYPES } from "./account-rules";
import { LIMITS, isRealDate, roundMoney } from "./validation-rules";

// ─── Limits ────────────────────────────────────────────────

// LIMITS and isRealDate live in validation-rules.ts (no server dependencies) so the browser
// can apply the same rules as the API; they are re-exported here for existing imports.
export { LIMITS, isRealDate };

// ─── Primitives ────────────────────────────────────────────

const text = (max: number, min = 1) => z.string().trim().min(min).max(max);

/**
 * Money amounts keep at most 2 decimals: the value is rounded to 2 dp first (so an older client
 * or a stored 12.345 does not fail), then range-checked. A value that rounds to 0 (0.004) fails
 * the positive check.
 */
const roundedNumber = z.number().transform(roundMoney);

/** Positive money amount: 0 < n <= 1e12, rounded to 2 decimals. */
const positiveAmount = roundedNumber.pipe(z.number().gt(0).lte(LIMITS.maxAmount));
/** Non-negative money amount: 0 <= n <= 1e12, rounded to 2 decimals. */
const nonNegativeAmount = roundedNumber.pipe(z.number().gte(0).lte(LIMITS.maxAmount));

const dateString = z.string().refine(isRealDate, "Must be a real date in YYYY-MM-DD format");

/** Date that may also be an empty string (the goals form allows an empty deadline). */
const dateOrEmpty = z.union([dateString, z.literal("")]);

/** Optional DB column: a date, null, or "" (stored as null). */
const nullableDate = z.union([dateString, z.literal("").transform(() => null), z.null()]);

const monthString = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Must be in YYYY-MM format");

const COLOR_RE = /^(#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|var\(--[a-z0-9-]{1,40}\))$/;
const color = z.string().trim().regex(COLOR_RE, "Must be a hex color or a var(--token)");

const icon = text(LIMITS.icon);

/** Reference to a category (or "overall" for budgets). Lenient so legacy/deleted ids still pass. */
const categoryRef = text(LIMITS.categoryRef);

const uuid = z.string().uuid();

/** Category ids: UUIDs from the store, or legacy `cat-*` default ids (T11 will change these). */
const categoryId = z.string().regex(/^[a-z0-9-]{1,64}$/, "Invalid category id");

const notes = z.string().trim().max(LIMITS.notes);

const transactionType = z.enum(TransactionType);
const frequency = z.enum(Frequency);
const recurringTag = z.enum(RecurringTag);
const assetType = z.enum(AssetType);
const lendBorrowType = z.enum(LendBorrowType);

/**
 * The client's LiabilityType uses "other"; Prisma's client enum key is `other_liability`
 * (`@map("other")`). Accept both and normalise to the Prisma value.
 */
const liabilityType = z
  .enum(["loan", "credit_card", "mortgage", "other", LiabilityType.other_liability])
  .transform((v): LiabilityType => (v === "other" ? LiabilityType.other_liability : v));

/** Update schemas must change something. */
const nonEmpty = (v: object) => Object.keys(v).length > 0;
const NON_EMPTY_MSG = "At least one field is required";

// ─── Transactions ──────────────────────────────────────────

const transactionShape = {
  title: text(LIMITS.title),
  amount: positiveAmount,
  type: transactionType,
  category: categoryRef,
  date: dateString,
  notes: notes.optional(),
};

export const transactionCreateSchema = z.strictObject({
  id: uuid.optional(),
  ...transactionShape,
});

export const transactionUpdateSchema = z
  .strictObject(transactionShape)
  .partial()
  .refine(nonEmpty, NON_EMPTY_MSG);

// ─── Accounts (T40b) ───────────────────────────────────────

/**
 * Reference to an account: lenient UUID SHAPE, not `z.uuid()`, because the default account id is
 * an md5 (see account-rules.ts `defaultAccountId`), not a version/variant-valid UUID. Whether the
 * account exists and belongs to the user is checked server-side.
 */
export const accountRef = z.string().regex(ACCOUNT_REF_RE, "Invalid account id");

/**
 * Optional `accountId` / `toAccountId` (null clears) for the transaction and recurring schemas.
 * NOT yet spread into `transactionShape` / `recurringShape`: the routes pass the parsed body
 * straight to Prisma (`data: body`), so accepting these keys before the schema and the route
 * checks exist (T40d, T40e) would turn a client request into a Prisma "unknown argument" 500.
 * T40d/T40e add `...accountFieldsShape` to those shapes together with the route changes.
 */
export const accountFieldsShape = {
  accountId: accountRef.nullable().optional(),
  toAccountId: accountRef.nullable().optional(),
};

/** Opening balance may be negative (card debt); rounded to 2 dp like every money amount. */
const openingBalance = roundedNumber.pipe(z.number().gte(-LIMITS.maxAmount).lte(LIMITS.maxAmount));

const accountShape = {
  name: text(LIMITS.name),
  type: z.enum(ACCOUNT_TYPES),
  openingBalance,
  sortOrder: z.number().int().gte(0).lte(1_000_000),
};

// openingBalance and sortOrder are optional on create (column defaults / max+1 on the server).
export const accountCreateSchema = z.strictObject({
  id: uuid.optional(),
  ...accountShape,
  openingBalance: accountShape.openingBalance.optional(),
  sortOrder: accountShape.sortOrder.optional(),
});

export const accountUpdateSchema = z
  .strictObject({ ...accountShape, archived: z.boolean() })
  .partial()
  .refine(nonEmpty, NON_EMPTY_MSG);

// ─── Categories ────────────────────────────────────────────

const categoryShape = {
  name: text(LIMITS.name),
  color,
  icon,
};

export const categoryCreateSchema = z.strictObject({
  id: categoryId.optional(),
  ...categoryShape,
});

export const categoryUpdateSchema = z
  .strictObject(categoryShape)
  .partial()
  .refine(nonEmpty, NON_EMPTY_MSG);

/** POST /api/categories/:id/reassign: the category that takes over the deleted one's rows. */
export const categoryReassignSchema = z.strictObject({
  toId: categoryId,
});

// ─── Budgets ───────────────────────────────────────────────

/**
 * POST /api/budgets is an upsert by (category, month). `id` is the client-generated row id,
 * used only if the upsert creates (so a later DELETE by that id finds the row).
 */
export const budgetSetSchema = z.strictObject({
  id: uuid.optional(),
  category: categoryRef,
  amount: positiveAmount,
  month: monthString,
});

// ─── Recurring ─────────────────────────────────────────────

const recurringShape = {
  title: text(LIMITS.title),
  amount: positiveAmount,
  type: transactionType,
  category: categoryRef,
  notes: notes.optional(),
  frequency,
  startDate: nullableDate.optional(),
  nextDueDate: nullableDate.optional(),
  paused: z.boolean().optional(),
  tag: recurringTag.nullable().optional(),
};

export const recurringCreateSchema = z.strictObject({
  id: uuid.optional(),
  ...recurringShape,
});

export const recurringUpdateSchema = z
  .strictObject(recurringShape)
  .partial()
  .refine(nonEmpty, NON_EMPTY_MSG);

/**
 * POST /api/recurring/apply. `today` is the client's local calendar date (the server runs in
 * UTC); the route additionally checks it is within a day of the server's UTC date.
 * `forceId` applies just that item's next occurrence now ("Apply" button); `dueDate` is the
 * due date the client was showing, so a stale or repeated click becomes a no-op.
 */
export const recurringApplySchema = z
  .strictObject({
    today: dateString,
    forceId: uuid.optional(),
    dueDate: dateString.optional(),
  })
  .refine((v) => v.forceId !== undefined || v.dueDate === undefined, {
    message: "dueDate requires forceId",
    path: ["dueDate"],
  });

// ─── Savings goals ─────────────────────────────────────────

const savingsGoalShape = {
  name: text(LIMITS.name),
  targetAmount: positiveAmount,
  savedAmount: nonNegativeAmount,
  color,
  icon,
  deadline: dateOrEmpty,
  category: categoryRef.nullable().optional(),
};

// savedAmount is optional on create (column defaults to 0).
export const savingsGoalCreateSchema = z.strictObject({
  id: uuid.optional(),
  ...savingsGoalShape,
  savedAmount: nonNegativeAmount.optional(),
});

export const savingsGoalUpdateSchema = z
  .strictObject(savingsGoalShape)
  .partial()
  .refine(nonEmpty, NON_EMPTY_MSG);

/**
 * POST /api/savings-goals/:id/adjust. A signed delta applied atomically on the server so two
 * tabs cannot overwrite each other's deposits. Zero is a harmless no-op and is allowed.
 */
export const savingsGoalAdjustSchema = z.strictObject({
  delta: roundedNumber.pipe(z.number().gte(-LIMITS.maxAmount).lte(LIMITS.maxAmount)),
});

// ─── Assets & liabilities ──────────────────────────────────

// An account can legitimately be zeroed out, so amount may be 0 here.
const assetShape = {
  name: text(LIMITS.name),
  amount: nonNegativeAmount,
  type: assetType,
  icon,
};

export const assetCreateSchema = z.strictObject({
  id: uuid.optional(),
  ...assetShape,
});

export const assetUpdateSchema = z
  .strictObject(assetShape)
  .partial()
  .refine(nonEmpty, NON_EMPTY_MSG);

const liabilityShape = {
  name: text(LIMITS.name),
  amount: nonNegativeAmount,
  type: liabilityType,
  icon,
};

export const liabilityCreateSchema = z.strictObject({
  id: uuid.optional(),
  ...liabilityShape,
});

export const liabilityUpdateSchema = z
  .strictObject(liabilityShape)
  .partial()
  .refine(nonEmpty, NON_EMPTY_MSG);

// ─── Net worth snapshots ───────────────────────────────────

export const netWorthSnapshotSchema = z.strictObject({
  month: monthString,
  assets: z.number().gte(0).lte(LIMITS.maxAggregate),
  liabilities: z.number().gte(0).lte(LIMITS.maxAggregate),
  netWorth: z.number().gte(-LIMITS.maxAggregate).lte(LIMITS.maxAggregate),
});

// ─── Lend & borrow ─────────────────────────────────────────

const lendBorrowShape = {
  person: text(LIMITS.person),
  amount: positiveAmount,
  type: lendBorrowType,
  method: text(LIMITS.method),
  date: dateString,
  note: notes.optional(),
  /**
   * Category of the PAIRED transaction (the lend/borrow row itself has none). Create: omitted
   * means the user's "Others" category. Update: omitted leaves the paired category alone.
   */
  category: categoryRef.optional(),
};

export const lendBorrowCreateSchema = z.strictObject({
  id: uuid.optional(),
  ...lendBorrowShape,
  method: lendBorrowShape.method.optional(),
});

export const lendBorrowUpdateSchema = z
  .strictObject(lendBorrowShape)
  .partial()
  .refine(nonEmpty, NON_EMPTY_MSG);

// ─── Settings ──────────────────────────────────────────────

export const THEMES = ["light", "dark", "system"] as const;
export const CURRENCIES = ["৳", "$", "€"] as const;

/** PATCH /api/settings: only these two columns are writable. */
export const settingsUpdateSchema = z
  .strictObject({
    theme: z.enum(THEMES),
    currency: z.enum(CURRENCIES),
  })
  .partial()
  .refine(nonEmpty, NON_EMPTY_MSG);

// ─── Merchant map ──────────────────────────────────────────

export const merchantMapSetSchema = z.strictObject({
  merchant: text(LIMITS.merchant),
  categoryId: categoryRef,
});

export const merchantMapDeleteSchema = z.strictObject({
  merchant: text(LIMITS.merchant),
});

// ─── Bulk import ───────────────────────────────────────────

export const transactionImportSchema = z
  .array(transactionCreateSchema)
  .max(LIMITS.importRows, `At most ${LIMITS.importRows} transactions per import`);

// ─── Demo data removal ─────────────────────────────────────

/**
 * POST /api/demo-data/remove. Demo transactions are found by their notes marker on the server;
 * budgets have no marker column, so the client names the ids it remembers. Goals are named by id
 * and the route additionally requires the demo name suffix.
 */
export const demoDataRemoveSchema = z.strictObject({
  budgetIds: z.array(uuid).max(LIMITS.demoRemoveIds),
  goalIds: z.array(uuid).max(LIMITS.demoRemoveIds),
});

// ─── AI routes ─────────────────────────────────────────────

export const aiSummarySaveSchema = z.strictObject({
  text: text(LIMITS.aiText),
  generatedAt: z.iso.datetime(),
  transactionCount: z.number().int().gte(0).lte(10_000_000),
});

export const categorizeMerchantSchema = z.strictObject({
  merchant: text(LIMITS.merchant),
  categories: z
    .array(
      z.strictObject({
        id: categoryRef,
        name: text(LIMITS.name),
      })
    )
    .min(1)
    .max(LIMITS.aiCategories),
});

const spendingRow = z.strictObject({
  category: z.string().trim().max(LIMITS.name),
  amount: z.number().gte(0).lte(LIMITS.maxAggregate),
  count: z.number().int().gte(0).lte(1_000_000),
});

export const spendingSummarySchema = z.strictObject({
  weeklySpending: z.array(spendingRow).max(LIMITS.aiSpendingRows),
  priorWeekSpending: z.array(spendingRow).max(LIMITS.aiSpendingRows),
  totalIncome: z.number().gte(0).lte(LIMITS.maxAggregate),
  totalExpense: z.number().gte(0).lte(LIMITS.maxAggregate),
  currency: z.enum(CURRENCIES),
  period: text(100),
});

// ─── Auth ──────────────────────────────────────────────────

export const AUTH_LIMITS = {
  passwordMin: 8,
  passwordMax: 128,
  emailMax: 254,
  /** Login only needs a sane bound: older accounts may have shorter passwords than the new minimum. */
  loginPasswordMax: 1024,
} as const;

/** Trimmed, lowercased, valid address of at most 254 characters. */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(AUTH_LIMITS.emailMax)
  .pipe(z.email());

/** New passwords (register, reset): 8-128 characters. Not trimmed: spaces are legitimate. */
export const newPasswordSchema = z
  .string()
  .min(AUTH_LIMITS.passwordMin, `Password must be at least ${AUTH_LIMITS.passwordMin} characters`)
  .max(AUTH_LIMITS.passwordMax, `Password must be at most ${AUTH_LIMITS.passwordMax} characters`);

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1).max(AUTH_LIMITS.loginPasswordMax),
});

export const registerSchema = z.strictObject({
  name: text(LIMITS.name),
  email: emailSchema,
  password: newPasswordSchema,
});

/** Not wired to a route while password reset is disabled (T13, routes return 410). Kept so the rules are fixed when it returns. */
export const resetPasswordSchema = z.strictObject({
  token: z.string().min(1).max(256),
  password: newPasswordSchema,
});
