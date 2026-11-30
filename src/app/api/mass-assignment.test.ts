import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const SESSION = { userId: "user-me", email: "me@example.com", name: "Me" };
const UUID = "3b241101-e2bb-4255-8caf-4136c566a962";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  prisma: {
    transaction: { update: vi.fn(), create: vi.fn(), createMany: vi.fn() },
    liability: { create: vi.fn() },
    settings: { upsert: vi.fn() },
  },
}));

vi.mock("@/lib/auth-api", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { PATCH as patchTransaction } from "./transactions/[id]/route";
import { POST as postTransaction } from "./transactions/route";
import { POST as importTransactions } from "./transactions/import/route";
import { POST as postLiability } from "./liabilities/route";
import { PATCH as patchSettings } from "./settings/route";

function jsonReq(method: string, body: unknown) {
  return new NextRequest("http://localhost/api/x", {
    method,
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });

const tx = {
  title: "Lunch",
  amount: 100,
  type: "expense",
  category: "cat-food",
  date: "2026-03-14",
  notes: "",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAuth.mockResolvedValue([SESSION, null]);
});

describe("auth is still enforced", () => {
  it("returns the 401 from requireAuth before touching the body or DB", async () => {
    mocks.requireAuth.mockResolvedValue([null, NextResponse.json({ error: "Unauthorized" }, { status: 401 })]);
    const res = await patchTransaction(jsonReq("PATCH", { title: "x" }), params("t1"));
    expect(res.status).toBe(401);
    expect(mocks.prisma.transaction.update).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/transactions/:id", () => {
  it.each([["userId", "victim"], ["id", UUID], ["createdAt", "2020-01-01T00:00:00Z"], ["bogus", 1]])(
    "rejects %s in the body with 400 and never calls prisma",
    async (key, value) => {
      const res = await patchTransaction(jsonReq("PATCH", { title: "x", [key]: value }), params("t1"));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("Invalid request body");
      expect(mocks.prisma.transaction.update).not.toHaveBeenCalled();
    }
  );

  it("updates scoped by the session user with exactly the validated fields", async () => {
    mocks.prisma.transaction.update.mockResolvedValue({ id: "t1", ...tx });
    const res = await patchTransaction(jsonReq("PATCH", { title: "  New  ", amount: 5 }), params("t1"));
    expect(res.status).toBe(200);
    expect(mocks.prisma.transaction.update).toHaveBeenCalledWith({
      where: { id: "t1", userId: "user-me" },
      data: { title: "New", amount: 5 },
    });
  });

  it("returns 404 (not 500) when the row is missing or belongs to someone else", async () => {
    mocks.prisma.transaction.update.mockRejectedValue(Object.assign(new Error("x"), { code: "P2025" }));
    const res = await patchTransaction(jsonReq("PATCH", { title: "x" }), params("nope"));
    expect(res.status).toBe(404);
  });

  it("returns 400 for invalid JSON", async () => {
    const res = await patchTransaction(jsonReq("PATCH", "{oops"), params("t1"));
    expect(res.status).toBe(400);
  });
});

describe("POST /api/transactions", () => {
  it("creates with the client uuid and the session userId", async () => {
    mocks.prisma.transaction.create.mockResolvedValue({ id: UUID, ...tx });
    const res = await postTransaction(jsonReq("POST", { id: UUID, ...tx }));
    expect(res.status).toBe(201);
    expect(mocks.prisma.transaction.create).toHaveBeenCalledWith({
      data: { id: UUID, ...tx, userId: "user-me" },
    });
  });

  it("rejects a body userId", async () => {
    const res = await postTransaction(jsonReq("POST", { ...tx, userId: "victim" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.transaction.create).not.toHaveBeenCalled();
  });

  it("returns 409 for a duplicate id", async () => {
    mocks.prisma.transaction.create.mockRejectedValue(Object.assign(new Error("x"), { code: "P2002" }));
    const res = await postTransaction(jsonReq("POST", { id: UUID, ...tx }));
    expect(res.status).toBe(409);
  });
});

describe("POST /api/transactions/import", () => {
  it("maps fields explicitly, forces the session userId and skips duplicates", async () => {
    mocks.prisma.transaction.createMany.mockResolvedValue({ count: 2 });
    const res = await importTransactions(jsonReq("POST", [{ id: UUID, ...tx }, tx]));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ count: 2 });
    const arg = mocks.prisma.transaction.createMany.mock.calls[0][0];
    expect(arg.skipDuplicates).toBe(true);
    expect(arg.data).toHaveLength(2);
    for (const row of arg.data) expect(row.userId).toBe("user-me");
    expect(arg.data[0].id).toBe(UUID);
  });

  it("rejects rows carrying userId and arrays over 5000", async () => {
    const r1 = await importTransactions(jsonReq("POST", [{ ...tx, userId: "victim" }]));
    expect(r1.status).toBe(400);
    const r2 = await importTransactions(jsonReq("POST", Array.from({ length: 5001 }, () => tx)));
    expect(r2.status).toBe(400);
    expect(mocks.prisma.transaction.createMany).not.toHaveBeenCalled();
  });

  it("rejects a non-array body", async () => {
    const res = await importTransactions(jsonReq("POST", tx));
    expect(res.status).toBe(400);
  });
});

describe("POST /api/liabilities", () => {
  it("maps the client's 'other' type to Prisma's enum value", async () => {
    mocks.prisma.liability.create.mockResolvedValue({});
    const res = await postLiability(
      jsonReq("POST", { id: UUID, name: "Misc", amount: 5, type: "other", icon: "💳" })
    );
    expect(res.status).toBe(201);
    expect(mocks.prisma.liability.create.mock.calls[0][0].data).toMatchObject({
      type: "other_liability",
      userId: "user-me",
    });
  });
});

describe("PATCH /api/settings", () => {
  it("rejects a body userId (no userId squatting)", async () => {
    const res = await patchSettings(jsonReq("PATCH", { theme: "dark", userId: "victim" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.settings.upsert).not.toHaveBeenCalled();
  });

  it("upserts with the session userId and only whitelisted fields", async () => {
    mocks.prisma.settings.upsert.mockResolvedValue({});
    const res = await patchSettings(jsonReq("PATCH", { theme: "dark" }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.settings.upsert).toHaveBeenCalledWith({
      where: { userId: "user-me" },
      update: { theme: "dark", currency: undefined },
      create: { userId: "user-me", theme: "dark", currency: undefined },
    });
  });
});
