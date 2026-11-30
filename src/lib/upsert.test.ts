import { describe, expect, it } from "vitest";
import { upsertById } from "./upsert";

type Row = { id: string; v: number };

describe("upsertById", () => {
  it("returns the same list when nothing is incoming", () => {
    const list: Row[] = [{ id: "a", v: 1 }];
    expect(upsertById(list, [])).toBe(list);
  });

  it("replaces known rows in place", () => {
    const out = upsertById([{ id: "a", v: 1 }, { id: "b", v: 2 }], [{ id: "b", v: 9 }]);
    expect(out).toEqual([{ id: "a", v: 1 }, { id: "b", v: 9 }]);
  });

  it("puts new rows at the front, newest (last incoming) first", () => {
    const out = upsertById([{ id: "a", v: 1 }], [{ id: "x", v: 1 }, { id: "y", v: 2 }]);
    expect(out.map((r) => r.id)).toEqual(["y", "x", "a"]);
  });

  it("is idempotent", () => {
    const incoming = [{ id: "x", v: 1 }, { id: "a", v: 5 }];
    const once = upsertById([{ id: "a", v: 1 }], incoming);
    expect(upsertById(once, incoming)).toEqual(once);
  });

  it("de-duplicates repeated incoming ids and does not mutate inputs", () => {
    const list: Row[] = [{ id: "a", v: 1 }];
    const incoming: Row[] = [{ id: "x", v: 1 }, { id: "x", v: 2 }];
    const out = upsertById(list, incoming);
    expect(out).toEqual([{ id: "x", v: 2 }, { id: "a", v: 1 }]);
    expect(list).toEqual([{ id: "a", v: 1 }]);
    expect(incoming).toHaveLength(2);
  });
});
