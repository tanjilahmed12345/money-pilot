import { describe, it, expect } from "vitest";
import { getSkeletonVariant } from "./skeletonVariant";

describe("getSkeletonVariant", () => {
  it.each([
    ["/", "dashboard"],
    ["/dashboard", "dashboard"],
    ["/transactions", "list"],
    ["/transactions/", "list"],
    ["/goals", "cards"],
    ["/budget", "cards"],
    ["/net-worth", "cards"],
    ["/analytics", "charts"],
    ["/reports", "charts"],
    ["/Reports", "charts"],
    ["/reports?mode=year", "charts"],
    ["/calendar", "generic"],
    ["/settings", "generic"],
    ["/does-not-exist", "generic"],
    ["/constructor", "generic"],
    ["/__proto__", "generic"],
  ])("%s -> %s", (path, expected) => {
    expect(getSkeletonVariant(path)).toBe(expected);
  });

  it("falls back to generic without a pathname", () => {
    expect(getSkeletonVariant(null)).toBe("generic");
    expect(getSkeletonVariant(undefined)).toBe("generic");
    expect(getSkeletonVariant("")).toBe("generic");
  });
});
