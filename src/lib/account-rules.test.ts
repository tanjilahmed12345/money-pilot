import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Account } from "@/types";
import {
  ACCOUNT_TYPES,
  compareAccounts,
  defaultAccountId,
  isAccountRef,
  resolveAccountId,
  resolveDefaultAccount,
  validateAccountFields,
} from "./account-rules";

/** The SQL form `md5('moneypilot:default-account:v1:' || userId)::uuid`, computed by node:crypto. */
function sqlDefaultId(userId: string): string {
  const h = createHash("md5").update("moneypilot:default-account:v1:" + userId, "utf8").digest("hex");
  return h.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

function acct(over: Partial<Account> & { id: string }): Account {
  return {
    name: over.id,
    type: "cash",
    openingBalance: 0,
    archived: false,
    sortOrder: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

describe("defaultAccountId", () => {
  it("matches the SQL md5 form for fixed vectors", () => {
    expect(defaultAccountId("user-1")).toBe("156a975b-41ac-01aa-7123-1742f937365a");
    expect(defaultAccountId("3b241101-e2bb-4255-8caf-4136c566a962")).toBe(
      "786a9a67-2e37-fb72-a3cb-e9337024881e"
    );
  });

  it("matches node:crypto for many user ids (uuids, cuids, odd strings)", () => {
    const ids: string[] = ["", " ", "a", "USER", "ñandú", "৳৳৳", "🤝", "x".repeat(300), "a:b:c", "'; DROP TABLE"];
    for (let i = 0; i < 500; i++) ids.push(randomUUID());
    for (let i = 0; i < 200; i++) ids.push("c" + Math.random().toString(36).slice(2) + i);
    for (const id of ids) expect(defaultAccountId(id), JSON.stringify(id)).toBe(sqlDefaultId(id));
  });

  it("is deterministic, per user, lowercase and UUID-shaped", () => {
    const u = randomUUID();
    expect(defaultAccountId(u)).toBe(defaultAccountId(u));
    expect(defaultAccountId(u)).not.toBe(defaultAccountId(randomUUID()));
    expect(defaultAccountId(u)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it("passes the lenient ref check even when it is not a valid v4/v5 UUID", () => {
    for (let i = 0; i < 100; i++) expect(isAccountRef(defaultAccountId(randomUUID()))).toBe(true);
  });
});

describe("isAccountRef", () => {
  it("accepts any hex UUID shape, either case", () => {
    expect(isAccountRef(A)).toBe(true);
    expect(isAccountRef(A.toUpperCase())).toBe(true);
    expect(isAccountRef("00000000-0000-0000-0000-000000000000")).toBe(true);
    expect(isAccountRef("ffffffff-ffff-ffff-ffff-ffffffffffff")).toBe(true);
  });

  it("rejects other shapes", () => {
    for (const v of [
      "",
      "abc",
      "cat-others",
      A + "0",
      A.slice(1),
      A.replace(/-/g, ""),
      "g1111111-1111-4111-8111-111111111111",
      ` ${A}`,
      `${A}\n`,
      "{" + A + "}",
      null,
      undefined,
      123,
      {},
    ]) {
      expect(isAccountRef(v), String(v)).toBe(false);
    }
  });
});

describe("ACCOUNT_TYPES", () => {
  it("lists the five migration enum values", () => {
    expect([...ACCOUNT_TYPES]).toEqual(["cash", "mobile_wallet", "bank", "card", "other"]);
  });
});

describe("validateAccountFields", () => {
  it("accepts a complete transfer between two accounts", () => {
    expect(validateAccountFields({ type: "transfer", accountId: A, toAccountId: B })).toEqual({ ok: true });
  });

  it("rejects a self-transfer on toAccountId", () => {
    expect(validateAccountFields({ type: "transfer", accountId: A, toAccountId: A })).toMatchObject({
      ok: false,
      field: "toAccountId",
    });
  });

  it("rejects a self-transfer even when incomplete transfers are allowed", () => {
    expect(
      validateAccountFields({ type: "transfer", accountId: A, toAccountId: A }, { allowIncompleteTransfer: true })
    ).toMatchObject({ ok: false, field: "toAccountId" });
  });

  it("rejects a transfer without destination (null or undefined) by default", () => {
    expect(validateAccountFields({ type: "transfer", accountId: A })).toMatchObject({
      ok: false,
      field: "toAccountId",
    });
    expect(validateAccountFields({ type: "transfer", accountId: A, toAccountId: null })).toMatchObject({
      ok: false,
      field: "toAccountId",
    });
  });

  it("accepts a transfer without destination when allowIncompleteTransfer is set", () => {
    const opts = { allowIncompleteTransfer: true };
    expect(validateAccountFields({ type: "transfer", accountId: A }, opts)).toEqual({ ok: true });
    expect(validateAccountFields({ type: "transfer" }, opts)).toEqual({ ok: true });
    expect(validateAccountFields({ type: "transfer", accountId: null, toAccountId: null }, opts)).toEqual({
      ok: true,
    });
  });

  it("rejects a transfer with a destination but no source, even when incomplete is allowed", () => {
    expect(validateAccountFields({ type: "transfer", toAccountId: B })).toMatchObject({
      ok: false,
      field: "accountId",
    });
    expect(
      validateAccountFields({ type: "transfer", accountId: null, toAccountId: B }, { allowIncompleteTransfer: true })
    ).toMatchObject({ ok: false, field: "accountId" });
  });

  it("rejects a destination on income and expense", () => {
    for (const type of ["income", "expense"] as const) {
      expect(validateAccountFields({ type, accountId: A, toAccountId: B })).toMatchObject({
        ok: false,
        field: "toAccountId",
      });
      // Also when incomplete transfers are allowed: that option is about transfers only.
      expect(
        validateAccountFields({ type, accountId: A, toAccountId: B }, { allowIncompleteTransfer: true })
      ).toMatchObject({ ok: false, field: "toAccountId" });
    }
  });

  it("accepts income and expense with or without a source, and with a null destination", () => {
    for (const type of ["income", "expense"] as const) {
      expect(validateAccountFields({ type })).toEqual({ ok: true });
      expect(validateAccountFields({ type, accountId: A })).toEqual({ ok: true });
      expect(validateAccountFields({ type, accountId: null, toAccountId: null })).toEqual({ ok: true });
    }
  });

  it("is a plain merged-state check: a legacy incomplete transfer fails by default", () => {
    // Route code validates merged state only when type/account fields are in the patch.
    expect(validateAccountFields({ type: "transfer", accountId: A, toAccountId: null })).toMatchObject({
      ok: false,
    });
  });

  it("returns a human message", () => {
    const r = validateAccountFields({ type: "transfer", accountId: A, toAccountId: A });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/different/i);
  });
});

describe("resolveDefaultAccount", () => {
  it("returns null for no accounts or only archived accounts", () => {
    expect(resolveDefaultAccount([])).toBeNull();
    expect(resolveDefaultAccount([acct({ id: A, archived: true })])).toBeNull();
  });

  it("picks the lowest sortOrder first", () => {
    const list = [acct({ id: A, sortOrder: 2 }), acct({ id: B, sortOrder: 1 })];
    expect(resolveDefaultAccount(list)?.id).toBe(B);
  });

  it("breaks sortOrder ties by createdAt", () => {
    const list = [
      acct({ id: A, createdAt: "2026-03-01T00:00:00.000Z" }),
      acct({ id: B, createdAt: "2026-02-01T00:00:00.000Z" }),
    ];
    expect(resolveDefaultAccount(list)?.id).toBe(B);
  });

  it("breaks full ties by id, independent of input order", () => {
    const x = acct({ id: A });
    const y = acct({ id: B });
    expect(resolveDefaultAccount([x, y])?.id).toBe(A);
    expect(resolveDefaultAccount([y, x])?.id).toBe(A);
  });

  it("skips archived accounts even when they sort first", () => {
    const list = [acct({ id: A, sortOrder: 0, archived: true }), acct({ id: B, sortOrder: 5 })];
    expect(resolveDefaultAccount(list)?.id).toBe(B);
  });

  it("sorts an unparseable createdAt last", () => {
    const list = [acct({ id: A, createdAt: "nope" }), acct({ id: B, createdAt: "2030-01-01T00:00:00.000Z" })];
    expect(resolveDefaultAccount(list)?.id).toBe(B);
    expect(compareAccounts(list[0], list[1])).toBeGreaterThan(0);
  });

  it("does not mutate its input", () => {
    const list = [acct({ id: B, sortOrder: 2 }), acct({ id: A, sortOrder: 1 })];
    const copy = structuredClone(list);
    resolveDefaultAccount(list);
    expect(list).toEqual(copy);
  });
});

describe("resolveAccountId", () => {
  const list = [acct({ id: A, sortOrder: 0 }), acct({ id: B, sortOrder: 1, archived: true })];

  it("keeps a known account, including an archived one", () => {
    expect(resolveAccountId(A, list)).toBe(A);
    expect(resolveAccountId(B, list)).toBe(B);
  });

  it("resolves null, undefined and unknown ids to the default account", () => {
    expect(resolveAccountId(null, list)).toBe(A);
    expect(resolveAccountId(undefined, list)).toBe(A);
    expect(resolveAccountId("33333333-3333-4333-8333-333333333333", list)).toBe(A);
  });

  it("returns null when there is no default account", () => {
    expect(resolveAccountId(null, [])).toBeNull();
    expect(resolveAccountId(null, [acct({ id: A, archived: true })])).toBeNull();
    expect(resolveAccountId("33333333-3333-4333-8333-333333333333", [])).toBeNull();
  });
});
