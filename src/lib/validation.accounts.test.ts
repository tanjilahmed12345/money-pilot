import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defaultAccountId } from "./account-rules";
import {
  accountCreateSchema,
  accountFieldsShape,
  accountRef,
  accountUpdateSchema,
  recurringCreateSchema,
  recurringUpdateSchema,
  transactionCreateSchema,
  transactionImportSchema,
  transactionUpdateSchema,
} from "./validation";

const UUID = "3b241101-e2bb-4255-8caf-4136c566a962";
const REF_A = "11111111-1111-4111-8111-111111111111";
const REF_B = "22222222-2222-4222-8222-222222222222";

const ok = (schema: z.ZodType, value: unknown) => schema.safeParse(value).success;

describe("accountRef", () => {
  it("accepts UUID-shaped ids, including a non-v4/v5 md5 default id", () => {
    expect(ok(accountRef, REF_A)).toBe(true);
    expect(ok(accountRef, UUID)).toBe(true);
    expect(ok(accountRef, REF_A.toUpperCase())).toBe(true);
    for (let i = 0; i < 50; i++) expect(ok(accountRef, defaultAccountId(randomUUID()))).toBe(true);
    // Documents why z.uuid() is not used: it rejects some of the md5-derived ids.
    const strict = Array.from({ length: 200 }, () => defaultAccountId(randomUUID())).filter(
      (id) => !z.uuid().safeParse(id).success
    );
    expect(strict.length).toBeGreaterThan(0);
  });

  it("rejects malformed refs", () => {
    for (const v of ["", "cash", "cat-others", REF_A + "x", REF_A.replace(/-/g, ""), ` ${REF_A}`, 1, null, {}]) {
      expect(ok(accountRef, v), String(v)).toBe(false);
    }
  });
});

describe("accountFieldsShape (exported for T40d/T40e)", () => {
  const schema = z.strictObject(accountFieldsShape);

  it("makes both fields optional, nullable refs", () => {
    expect(ok(schema, {})).toBe(true);
    expect(ok(schema, { accountId: REF_A })).toBe(true);
    expect(ok(schema, { accountId: REF_A, toAccountId: REF_B })).toBe(true);
    expect(ok(schema, { accountId: null, toAccountId: null })).toBe(true);
  });

  it("rejects bad refs and unknown keys", () => {
    expect(ok(schema, { accountId: "cash" })).toBe(false);
    expect(ok(schema, { toAccountId: "" })).toBe(false);
    expect(ok(schema, { accountId: 5 })).toBe(false);
    expect(ok(schema, { userId: "u1" })).toBe(false);
  });

  it("composes into a transaction-like strict schema without zod defaults", () => {
    const composed = z.strictObject({ title: z.string(), ...accountFieldsShape });
    expect(composed.parse({ title: "t" })).toEqual({ title: "t" }); // no key invented
    const partial = composed.partial().parse({ title: "t" });
    expect(Object.keys(partial)).toEqual(["title"]); // PATCH cannot overwrite stored accounts
  });
});

describe("accountCreateSchema", () => {
  const base = { name: "bKash", type: "mobile_wallet" };

  it("accepts the minimal body and a full body", () => {
    expect(ok(accountCreateSchema, base)).toBe(true);
    expect(
      ok(accountCreateSchema, { id: UUID, ...base, openingBalance: 1500.5, sortOrder: 3 })
    ).toBe(true);
  });

  it("accepts every account type", () => {
    for (const type of ["cash", "mobile_wallet", "bank", "card", "other"]) {
      expect(ok(accountCreateSchema, { name: "x", type }), type).toBe(true);
    }
  });

  it("rejects an unknown type, including the Prisma-style or wrong-case ones", () => {
    for (const type of ["wallet", "Cash", "BANK", "", 1, null, undefined]) {
      expect(ok(accountCreateSchema, { name: "x", type }), String(type)).toBe(false);
    }
  });

  it("trims the name and rejects empty, blank and over-long names", () => {
    expect(accountCreateSchema.parse({ ...base, name: "  Bank  " }).name).toBe("Bank");
    expect(ok(accountCreateSchema, { ...base, name: "" })).toBe(false);
    expect(ok(accountCreateSchema, { ...base, name: "   " })).toBe(false);
    expect(ok(accountCreateSchema, { ...base, name: "x".repeat(201) })).toBe(false);
    expect(ok(accountCreateSchema, { ...base, name: "x".repeat(200) })).toBe(true);
    expect(ok(accountCreateSchema, { type: "cash" })).toBe(false);
  });

  it("rejects mass assignment of userId, archived, timestamps and other keys", () => {
    for (const extra of [
      { userId: "u1" },
      { archived: true },
      { createdAt: "2026-01-01" },
      { updatedAt: "2026-01-01" },
      { balance: 100 },
      { isDefault: true },
    ]) {
      expect(ok(accountCreateSchema, { ...base, ...extra }), JSON.stringify(extra)).toBe(false);
    }
  });

  it("requires a real UUID for a client-supplied id", () => {
    expect(ok(accountCreateSchema, { ...base, id: "not-a-uuid" })).toBe(false);
    expect(ok(accountCreateSchema, { ...base, id: "" })).toBe(false);
  });

  it("allows negative and zero opening balances and rounds to 2 dp", () => {
    expect(accountCreateSchema.parse({ ...base, openingBalance: -300 }).openingBalance).toBe(-300);
    expect(accountCreateSchema.parse({ ...base, openingBalance: 0 }).openingBalance).toBe(0);
    expect(accountCreateSchema.parse({ ...base, openingBalance: 10.005 }).openingBalance).toBe(10.01);
    expect(accountCreateSchema.parse({ ...base, openingBalance: -10.005 }).openingBalance).toBe(-10.01);
    expect(accountCreateSchema.parse({ ...base, openingBalance: 0.1 + 0.2 }).openingBalance).toBe(0.3);
  });

  it("rejects out-of-range and non-finite opening balances", () => {
    for (const v of [1e12 + 1, -1e12 - 1, NaN, Infinity, -Infinity, "5", null]) {
      expect(ok(accountCreateSchema, { ...base, openingBalance: v }), String(v)).toBe(false);
    }
    expect(ok(accountCreateSchema, { ...base, openingBalance: 1e12 })).toBe(true);
    expect(ok(accountCreateSchema, { ...base, openingBalance: -1e12 })).toBe(true);
  });

  it("validates sortOrder as a bounded non-negative integer", () => {
    expect(ok(accountCreateSchema, { ...base, sortOrder: 0 })).toBe(true);
    for (const v of [-1, 1.5, 1_000_001, NaN, "1", null]) {
      expect(ok(accountCreateSchema, { ...base, sortOrder: v }), String(v)).toBe(false);
    }
  });

  it("applies no zod defaults (omitted optional fields stay omitted)", () => {
    expect(accountCreateSchema.parse(base)).toEqual({ name: "bKash", type: "mobile_wallet" });
  });
});

describe("accountUpdateSchema", () => {
  it("accepts any single field", () => {
    expect(ok(accountUpdateSchema, { name: "Nagad" })).toBe(true);
    expect(ok(accountUpdateSchema, { type: "bank" })).toBe(true);
    expect(ok(accountUpdateSchema, { openingBalance: -5 })).toBe(true);
    expect(ok(accountUpdateSchema, { sortOrder: 2 })).toBe(true);
    expect(ok(accountUpdateSchema, { archived: true })).toBe(true);
    expect(ok(accountUpdateSchema, { archived: false })).toBe(true);
  });

  it("requires at least one field", () => {
    expect(ok(accountUpdateSchema, {})).toBe(false);
  });

  it("rejects id, userId and unknown keys", () => {
    expect(ok(accountUpdateSchema, { id: UUID, name: "x" })).toBe(false);
    expect(ok(accountUpdateSchema, { userId: "u1", name: "x" })).toBe(false);
    expect(ok(accountUpdateSchema, { createdAt: "2026-01-01" })).toBe(false);
  });

  it("validates fields like create, and archived must be a boolean", () => {
    expect(ok(accountUpdateSchema, { name: "" })).toBe(false);
    expect(ok(accountUpdateSchema, { type: "wallet" })).toBe(false);
    expect(ok(accountUpdateSchema, { openingBalance: 1e13 })).toBe(false);
    expect(ok(accountUpdateSchema, { archived: "true" })).toBe(false);
    expect(ok(accountUpdateSchema, { archived: 1 })).toBe(false);
    expect(ok(accountUpdateSchema, { sortOrder: -1 })).toBe(false);
  });

  it("does not materialise omitted fields (a partial PATCH cannot reset opening balance)", () => {
    expect(accountUpdateSchema.parse({ name: "Nagad" })).toEqual({ name: "Nagad" });
  });
});

// T40b deliberately does NOT wire accountId/toAccountId into the existing schemas: the routes
// pass the parsed body to Prisma, which would reject the unknown column until T40d/T40e. These
// tests pin today's behaviour so that wiring them later is a conscious, tested change.
describe("existing transaction and recurring schemas are unchanged before T40d/T40e", () => {
  const tx = { title: "Lunch", amount: 10, type: "expense", category: "cat-food", date: "2026-05-01" };
  const rec = { title: "Rent", amount: 100, type: "expense", category: "cat-bills", frequency: "monthly" };

  it("still accept bodies without account fields", () => {
    expect(ok(transactionCreateSchema, tx)).toBe(true);
    expect(ok(transactionUpdateSchema, { title: "x" })).toBe(true);
    expect(ok(transactionImportSchema, [tx])).toBe(true);
    expect(ok(recurringCreateSchema, rec)).toBe(true);
    expect(ok(recurringUpdateSchema, { title: "x" })).toBe(true);
  });

  it("still reject accountId and toAccountId as unknown keys", () => {
    for (const extra of [{ accountId: REF_A }, { toAccountId: REF_B }]) {
      expect(ok(transactionCreateSchema, { ...tx, ...extra })).toBe(false);
      expect(ok(transactionUpdateSchema, extra)).toBe(false);
      expect(ok(transactionImportSchema, [{ ...tx, ...extra }])).toBe(false);
      expect(ok(recurringCreateSchema, { ...rec, ...extra })).toBe(false);
      expect(ok(recurringUpdateSchema, extra)).toBe(false);
    }
  });

  it("show that spreading accountFieldsShape is what T40d/T40e will do (strict, optional, nullable)", () => {
    const create = z.strictObject({ title: z.string(), ...accountFieldsShape });
    expect(ok(create, { title: "x", accountId: REF_A, toAccountId: null })).toBe(true);
    expect(ok(create, { title: "x", accountId: "nope" })).toBe(false);
    expect(ok(create, { title: "x", userId: "u" })).toBe(false);
  });
});
