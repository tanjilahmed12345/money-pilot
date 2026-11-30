/**
 * First-run "Get started" card (T31): which steps are done, whether the card shows, and the
 * dismissal flag. Pure so it can be unit-tested; the dismissal storage is passed in.
 */

export type GetStartedStepId = "transaction" | "budget" | "import" | "demo";

export interface GetStartedStep {
  id: GetStartedStepId;
  title: string;
  description: string;
  /** Link target; "demo" and "transaction" are in-page actions instead. */
  href?: string;
  /** true/false for steps with a completion signal, null for steps that have none. */
  done: boolean | null;
}

export interface GetStartedInput {
  transactionCount: number;
  budgetCount: number;
}

export function getStartedSteps({ transactionCount, budgetCount }: GetStartedInput): GetStartedStep[] {
  return [
    {
      id: "transaction",
      title: "Add your first transaction",
      description: "Record an expense or income to see your dashboard come alive.",
      done: transactionCount > 0,
    },
    {
      id: "budget",
      title: "Set a monthly budget",
      description: "Get warned before you overspend.",
      href: "/budget",
      done: budgetCount > 0,
    },
    {
      id: "import",
      title: "Import a bank CSV",
      description: "Bring in your statement and let MoneyPilot categorise it.",
      href: "/import",
      // No reliable signal: imported rows look like any other transaction.
      done: null,
    },
    {
      id: "demo",
      title: "Try with demo data",
      description: "Explore with three months of sample Bangladeshi spending. Easy to remove.",
      done: null,
    },
  ];
}

/** The card shows only for a user with no transactions who has not dismissed it. */
export function shouldShowGetStarted(input: { transactionCount: number; dismissed: boolean }): boolean {
  return input.transactionCount === 0 && !input.dismissed;
}

/**
 * The dismissal is forgotten as soon as the user has any transaction, so the card comes back
 * if the data later becomes empty again (and only then).
 */
export function reconcileDismissed(transactionCount: number, dismissed: boolean): boolean {
  return transactionCount > 0 ? false : dismissed;
}

export const GET_STARTED_DISMISSED_KEY = "moneypilot:get-started-dismissed";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null; // blocked (private mode, disabled cookies)
  }
}

export function readDismissed(storage: StorageLike | null = defaultStorage()): boolean {
  try {
    return storage?.getItem(GET_STARTED_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeDismissed(dismissed: boolean, storage: StorageLike | null = defaultStorage()): void {
  try {
    if (!storage) return;
    if (dismissed) storage.setItem(GET_STARTED_DISMISSED_KEY, "1");
    else storage.removeItem(GET_STARTED_DISMISSED_KEY);
  } catch {
    // Blocked or full: the card just reappears next visit.
  }
}
