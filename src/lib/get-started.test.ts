import { describe, it, expect } from "vitest";
import {
  GET_STARTED_DISMISSED_KEY,
  getStartedSteps,
  readDismissed,
  reconcileDismissed,
  shouldShowGetStarted,
  writeDismissed,
} from "./get-started";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

const done = (input: { transactionCount: number; budgetCount: number }) =>
  Object.fromEntries(getStartedSteps(input).map((s) => [s.id, s.done]));

describe("getStartedSteps", () => {
  it("lists the four steps in order, with links for budget and import", () => {
    const steps = getStartedSteps({ transactionCount: 0, budgetCount: 0 });
    expect(steps.map((s) => s.id)).toEqual(["transaction", "budget", "import", "demo"]);
    expect(steps.find((s) => s.id === "budget")?.href).toBe("/budget");
    expect(steps.find((s) => s.id === "import")?.href).toBe("/import");
    expect(steps.find((s) => s.id === "transaction")?.href).toBeUndefined();
    expect(steps.find((s) => s.id === "demo")?.href).toBeUndefined();
  });

  it("nothing is done for an empty account", () => {
    expect(done({ transactionCount: 0, budgetCount: 0 })).toEqual({
      transaction: false,
      budget: false,
      import: null,
      demo: null,
    });
  });

  it("the transaction step is done once there is a transaction", () => {
    expect(done({ transactionCount: 1, budgetCount: 0 }).transaction).toBe(true);
    expect(done({ transactionCount: 1, budgetCount: 0 }).budget).toBe(false);
  });

  it("the budget step is done once there is a budget", () => {
    expect(done({ transactionCount: 0, budgetCount: 2 }).budget).toBe(true);
    expect(done({ transactionCount: 0, budgetCount: 2 }).transaction).toBe(false);
  });

  it("steps without a completion signal never show a tick", () => {
    const d = done({ transactionCount: 50, budgetCount: 5 });
    expect(d.import).toBeNull();
    expect(d.demo).toBeNull();
  });
});

describe("shouldShowGetStarted", () => {
  it("shows for an empty, undismissed account", () => {
    expect(shouldShowGetStarted({ transactionCount: 0, dismissed: false })).toBe(true);
  });
  it("hides once dismissed", () => {
    expect(shouldShowGetStarted({ transactionCount: 0, dismissed: true })).toBe(false);
  });
  it("hides when there are transactions, dismissed or not", () => {
    expect(shouldShowGetStarted({ transactionCount: 1, dismissed: false })).toBe(false);
    expect(shouldShowGetStarted({ transactionCount: 1, dismissed: true })).toBe(false);
  });
});

describe("reconcileDismissed (reappears only when data becomes empty again)", () => {
  it("keeps a dismissal while the account stays empty", () => {
    expect(reconcileDismissed(0, true)).toBe(true);
    expect(reconcileDismissed(0, false)).toBe(false);
  });

  it("forgets the dismissal once there is data", () => {
    expect(reconcileDismissed(3, true)).toBe(false);
  });

  it("walks the full lifecycle: dismiss, add data, empty again", () => {
    let dismissed = false;
    dismissed = true; // user dismisses on an empty account
    expect(shouldShowGetStarted({ transactionCount: 0, dismissed })).toBe(false);
    dismissed = reconcileDismissed(2, dismissed); // data arrives
    expect(dismissed).toBe(false);
    dismissed = reconcileDismissed(0, dismissed); // data removed again
    expect(shouldShowGetStarted({ transactionCount: 0, dismissed })).toBe(true);
  });
});

describe("dismissal storage", () => {
  it("round-trips and clears", () => {
    const s = memoryStorage();
    expect(readDismissed(s)).toBe(false);
    writeDismissed(true, s);
    expect(s.getItem(GET_STARTED_DISMISSED_KEY)).toBe("1");
    expect(readDismissed(s)).toBe(true);
    writeDismissed(false, s);
    expect(readDismissed(s)).toBe(false);
  });

  it("ignores unexpected stored values", () => {
    expect(readDismissed(memoryStorage({ [GET_STARTED_DISMISSED_KEY]: "true" }))).toBe(false);
  });

  it("never throws when storage is blocked or missing", () => {
    const boom = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readDismissed(boom)).toBe(false);
    expect(() => writeDismissed(true, boom)).not.toThrow();
    expect(() => writeDismissed(false, boom)).not.toThrow();
    expect(readDismissed(null)).toBe(false);
    expect(() => writeDismissed(true, null)).not.toThrow();
  });
});
