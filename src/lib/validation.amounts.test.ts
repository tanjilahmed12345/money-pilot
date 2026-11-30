import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { roundMoney } from "./validation-rules";
import {
  assetCreateSchema,
  budgetSetSchema,
  lendBorrowCreateSchema,
  liabilityCreateSchema,
  recurringCreateSchema,
  savingsGoalAdjustSchema,
  savingsGoalCreateSchema,
  transactionCreateSchema,
  transactionImportSchema,
  transactionUpdateSchema,
} from "./validation";

const UUID = "3b241101-e2bb-4255-8caf-4136c566a962";
const ok = (schema: z.ZodType, value: unknown) => schema.safeParse(value).success;

const txCreate = {
  id: UUID,
  title: "Lunch",
  amount: 250.5,
  type: "expense",
  category: "cat-food",
  date: "2026-03-14",
  notes: "",
};
const recCreate = {
  id: UUID,
  title: "Netflix",
  amount: 500,
  type: "expense",
  category: "cat-entertainment",
  notes: "",
  frequency: "monthly",
  startDate: "2026-03-01",
  tag: "subscription",
  nextDueDate: "2026-04-01",
  paused: false,
};
const goalCreate = {
  id: UUID,
  name: "Trip",
  targetAmount: 50000,
  savedAmount: 0,
  icon: "🏖️",
  color: "#3b82f6",
  deadline: "2026-12-31",
};
const assetCreate = { id: UUID, name: "Savings", amount: 10000, type: "bank", icon: "🏦" };
const liabCreate = { id: UUID, name: "Car loan", amount: 20000, type: "loan", icon: "🚗" };
const lbCreate = {
  id: UUID,
  person: "Rahim",
  amount: 1000,
  type: "lent",
  method: "cash",
  date: "2026-03-14",
  note: "",
};

describe("roundMoney", () => {
  it("rounds half up to 2 decimals despite binary floats", () => {
    expect(roundMoney(1.005)).toBe(1.01);
    expect(roundMoney(12.345)).toBe(12.35);
    expect(roundMoney(0.1 + 0.2)).toBe(0.3);
    expect(roundMoney(-12.345)).toBe(-12.35);
    expect(roundMoney(250.5)).toBe(250.5);
  });

  it("never returns negative zero and passes non-finite values through", () => {
    expect(Object.is(roundMoney(-0.004), 0)).toBe(true);
    expect(roundMoney(NaN)).toBeNaN();
    expect(roundMoney(Infinity)).toBe(Infinity);
  });
});

describe("money amounts are rounded to 2 decimals by the API schemas", () => {
  it("rounds transaction, budget, recurring, goal, asset, liability and lend/borrow amounts", () => {
    expect(transactionCreateSchema.parse({ ...txCreate, amount: 12.345 }).amount).toBe(12.35);
    expect(transactionCreateSchema.parse({ ...txCreate, amount: 0.1 + 0.2 }).amount).toBe(0.3);
    expect(transactionUpdateSchema.parse({ amount: 9.999 }).amount).toBe(10);
    expect(budgetSetSchema.parse({ category: "overall", amount: 100.004, month: "2026-03" }).amount).toBe(100);
    expect(recurringCreateSchema.parse({ ...recCreate, amount: 5.555 }).amount).toBe(5.56);
    expect(
      savingsGoalCreateSchema.parse({ ...goalCreate, targetAmount: 100.126, savedAmount: 0.015 })
    ).toMatchObject({ targetAmount: 100.13, savedAmount: 0.02 });
    expect(assetCreateSchema.parse({ ...assetCreate, amount: 1.234 }).amount).toBe(1.23);
    expect(liabilityCreateSchema.parse({ ...liabCreate, amount: 1.236 }).amount).toBe(1.24);
    expect(lendBorrowCreateSchema.parse({ ...lbCreate, amount: 250.505 }).amount).toBe(250.51);
    expect(savingsGoalAdjustSchema.parse({ delta: -10.006 }).delta).toBe(-10.01);
  });

  it("leaves 2-decimal amounts untouched", () => {
    expect(transactionCreateSchema.parse({ ...txCreate, amount: 250.5 }).amount).toBe(250.5);
    expect(transactionCreateSchema.parse({ ...txCreate, amount: 1e12 }).amount).toBe(1e12);
    expect(transactionCreateSchema.parse({ ...txCreate, amount: 0.01 }).amount).toBe(0.01);
  });

  it("a positive amount that rounds to zero is still rejected", () => {
    expect(ok(transactionCreateSchema, { ...txCreate, amount: 0.004 })).toBe(false);
    expect(ok(budgetSetSchema, { category: "overall", amount: 0.001, month: "2026-03" })).toBe(false);
    expect(ok(transactionCreateSchema, { ...txCreate, amount: 0.005 })).toBe(true);
  });

  it("non-negative amounts accept values that round to zero", () => {
    expect(assetCreateSchema.parse({ ...assetCreate, amount: 0.004 }).amount).toBe(0);
  });

  it("still rejects values above the cap, non-numbers and negatives", () => {
    expect(ok(transactionCreateSchema, { ...txCreate, amount: 1e12 + 0.004 })).toBe(true);
    expect(ok(transactionCreateSchema, { ...txCreate, amount: 1e12 + 0.4 })).toBe(false);
    expect(ok(transactionCreateSchema, { ...txCreate, amount: 1e12 + 1 })).toBe(false);
    expect(ok(transactionCreateSchema, { ...txCreate, amount: "10.555" })).toBe(false);
    expect(ok(transactionCreateSchema, { ...txCreate, amount: NaN })).toBe(false);
    expect(ok(transactionCreateSchema, { ...txCreate, amount: -0.5 })).toBe(false);
    expect(ok(savingsGoalAdjustSchema, { delta: Infinity })).toBe(false);
  });

  it("the import schema rounds each row", () => {
    const r = transactionImportSchema.parse([{ ...txCreate, amount: 3.456 }]);
    expect(r[0].amount).toBe(3.46);
  });
});

import { savingsGoalAdjustSchema as adjustSchemaT37 } from "./validation";
describe("adjust delta rounding to zero", () => {
  it("rounds ±0.004 to exactly +0", () => {
    expect(Object.is(adjustSchemaT37.parse({ delta: -0.004 }).delta, 0)).toBe(true);
    expect(Object.is(adjustSchemaT37.parse({ delta: 0.004 }).delta, 0)).toBe(true);
  });
});
