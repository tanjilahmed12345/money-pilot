import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { handlePrismaError, MAX_BODY_BYTES, MAX_IMPORT_BODY_BYTES, parseJson } from "./api-utils";

const schema = z.strictObject({ name: z.string().max(5), n: z.number().gt(0) });

function req(body: string, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/x", { method: "POST", body, headers });
}

describe("parseJson", () => {
  it("returns parsed data for a valid body", async () => {
    const [data, err] = await parseJson(req(JSON.stringify({ name: "a", n: 1 })), schema);
    expect(err).toBeNull();
    expect(data).toEqual({ name: "a", n: 1 });
  });

  it("returns 400 'Invalid JSON' for malformed or empty bodies", async () => {
    for (const body of ["{not json", ""]) {
      const [data, err] = await parseJson(req(body), schema);
      expect(data).toBeNull();
      expect(err!.status).toBe(400);
      expect(await err!.json()).toEqual({ error: "Invalid JSON" });
    }
  });

  it("returns 400 with issue paths, without echoing values or stack traces", async () => {
    const [data, err] = await parseJson(req(JSON.stringify({ name: "toolongvalue", n: -1, userId: "victim" })), schema);
    expect(data).toBeNull();
    expect(err!.status).toBe(400);
    const body = await err!.json();
    expect(body.error).toBe("Invalid request body");
    const paths = body.issues.map((i: { path: string }) => i.path);
    expect(paths).toContain("name");
    expect(paths).toContain("n");
    expect(JSON.stringify(body)).not.toContain("toolongvalue");
    expect(JSON.stringify(body)).not.toContain("stack");
  });

  it("caps issues at 20", async () => {
    const [, err] = await parseJson(req(JSON.stringify(Array.from({ length: 100 }, () => 1))), z.array(z.string()));
    const body = await err!.json();
    expect(body.issues).toHaveLength(20);
  });

  it("rejects when content-length exceeds the cap (413) without reading the body", async () => {
    const r = req("{}", { "content-length": String(MAX_BODY_BYTES + 1) });
    const text = vi.spyOn(r, "text");
    const [data, err] = await parseJson(r, schema);
    expect(data).toBeNull();
    expect(err!.status).toBe(413);
    expect(text).not.toHaveBeenCalled();
  });

  it("rejects when the text exceeds the cap without a content-length header (413)", async () => {
    const big = JSON.stringify({ name: "a", n: 1, pad: "x".repeat(MAX_BODY_BYTES) });
    const [data, err] = await parseJson(req(big), schema);
    expect(data).toBeNull();
    expect(err!.status).toBe(413);
  });

  it("honours a larger per-route cap (import)", async () => {
    const pad = "x".repeat(MAX_BODY_BYTES + 10);
    const loose = z.object({ pad: z.string() });
    const body = JSON.stringify({ pad });
    const [data, err] = await parseJson(req(body), loose, { maxBytes: MAX_IMPORT_BODY_BYTES });
    expect(err).toBeNull();
    expect(data!.pad.length).toBe(pad.length);
    const [, err2] = await parseJson(req(body, { "content-length": String(MAX_IMPORT_BODY_BYTES + 1) }), loose, {
      maxBytes: MAX_IMPORT_BODY_BYTES,
    });
    expect(err2!.status).toBe(413);
  });
});

describe("handlePrismaError", () => {
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  afterEach(() => spy.mockClear());

  it("maps P2025 to 404", async () => {
    const res = handlePrismaError({ code: "P2025", message: "not found" }, "t");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("maps P2002 to 409", async () => {
    const res = handlePrismaError(Object.assign(new Error("Unique constraint failed on id"), { code: "P2002" }), "t");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Already exists" });
  });

  it("maps everything else to a generic 500 and logs server-side without leaking details", async () => {
    const err = Object.assign(new Error("Invalid `prisma.x.create()` invocation:\nsecret row data"), { code: "P2003" });
    const res = handlePrismaError(err, "transactions.create");
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Internal server error" });
    expect(spy).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(spy.mock.calls[0]);
    expect(logged).toContain("transactions.create");
    expect(logged).toContain("P2003");
    expect(logged).not.toContain("secret row data");
  });

  it("handles non-Error throwables", async () => {
    const res = handlePrismaError("boom", "t");
    expect(res.status).toBe(500);
  });
});
