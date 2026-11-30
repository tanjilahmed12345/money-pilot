export type TransactionType = "income" | "expense" | "transfer";

export interface Transaction {
  id: string;
  title: string;
  amount: number;
  type: TransactionType;
  category: string;
  date: string; // ISO date string
  notes: string;
  // Accounts (T40). Optional: rows from before accounts exist carry none, and a missing or unknown
  // id resolves to the default account at read time. For a transfer, accountId is the source and
  // toAccountId the destination.
  accountId?: string | null;
  toAccountId?: string | null;
}

export type AccountType = "cash" | "mobile_wallet" | "bank" | "card" | "other";

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  openingBalance: number; // may be negative (card debt)
  archived: boolean;
  sortOrder: number;
  createdAt: string; // ISO date-time string
}

export interface Category {
  id: string;
  name: string;
  color: string;
  icon: string;
}

export interface Budget {
  id: string;
  category: string; // category id or "overall"
  amount: number;
  month: string; // YYYY-MM
}

export type Currency = "৳" | "$" | "€";
export type ThemeMode = "light" | "dark" | "system";

export interface Settings {
  theme: ThemeMode;
  currency: Currency;
}

export type RecurringTag = "subscription" | "bill" | "income" | "other";

export interface RecurringTransaction {
  id: string;
  title: string;
  amount: number;
  type: TransactionType;
  category: string;
  notes: string;
  frequency: "daily" | "weekly" | "monthly" | "yearly";
  startDate?: string;
  nextDueDate?: string;
  paused?: boolean;
  tag?: RecurringTag;
  accountId?: string | null;
  toAccountId?: string | null;
}

export interface SavingsGoal {
  id: string;
  name: string;
  targetAmount: number;
  savedAmount: number;
  color: string;
  icon: string;
  deadline: string; // ISO date string
  // Linked savings category id. null = explicitly unlinked (what the server returns and what an
  // unlink PATCH sends: JSON drops undefined, so undefined would never persist).
  category?: string | null;
}

export type AssetType = "bank" | "investment" | "property" | "cash" | "other";
export type LiabilityType = "loan" | "credit_card" | "mortgage" | "other";

export interface Asset {
  id: string;
  name: string;
  amount: number;
  type: AssetType;
  icon: string;
}

export interface Liability {
  id: string;
  name: string;
  amount: number;
  type: LiabilityType;
  icon: string;
}

export interface NetWorthSnapshot {
  month: string; // YYYY-MM
  assets: number;
  liabilities: number;
  netWorth: number;
}

export type LendBorrowType = "lent" | "borrowed";

export interface LendBorrowTransaction {
  id: string;
  person: string;
  amount: number;
  type: LendBorrowType;
  method: string;
  date: string;
  note: string;
}

export interface FilterState {
  search: string;
  type: TransactionType | "all";
  category: string;
  categories: string[];
  dateFrom: string;
  dateTo: string;
  amountMin: string;
  amountMax: string;
  sortBy: "date" | "amount";
  sortOrder: "asc" | "desc";
  source: "all" | "regular" | "lend-borrow";
}
