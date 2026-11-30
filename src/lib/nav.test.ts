import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BOTTOM_NAV,
  NAV_SECTIONS,
  isActiveRoute,
  isEditableTarget,
  isQuickAddShortcut,
  type ShortcutEventLike,
  type ShortcutTargetLike,
} from "./nav";

const el = (tagName: string, extra: Partial<ShortcutTargetLike> = {}): ShortcutTargetLike => ({ tagName, ...extra });

const key = (over: Partial<ShortcutEventLike> = {}): ShortcutEventLike => ({
  key: "n",
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  target: el("BODY"),
  ...over,
});

describe("nav config", () => {
  const allHrefs = NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.href));

  const ROUTES = [
    "/dashboard",
    "/calendar",
    "/transactions",
    "/recurring",
    "/import",
    "/budget",
    "/goals",
    "/net-worth",
    "/lend-borrow",
    "/analytics",
    "/reports",
    "/settings",
  ];

  it("lists every route exactly once, with no duplicates", () => {
    expect(allHrefs).toHaveLength(12);
    expect(new Set(allHrefs).size).toBe(allHrefs.length);
    expect([...allHrefs].sort()).toEqual([...ROUTES].sort());
    expect(allHrefs.every((h) => h.startsWith("/"))).toBe(true);
  });

  it("has six sections in order: Home, Money, Plan, Wealth, Insights, Settings", () => {
    expect(NAV_SECTIONS.map((s) => s.title)).toEqual(["Home", "Money", "Plan", "Wealth", "Insights", "Settings"]);
    expect(new Set(NAV_SECTIONS.map((s) => s.id)).size).toBe(NAV_SECTIONS.length);
  });

  it("groups the pages as specified, in display order", () => {
    expect(Object.fromEntries(NAV_SECTIONS.map((s) => [s.title, s.items.map((i) => i.href)]))).toEqual({
      Home: ["/dashboard", "/calendar"],
      Money: ["/transactions", "/recurring", "/import"],
      Plan: ["/budget", "/goals"],
      Wealth: ["/net-worth", "/lend-borrow"],
      Insights: ["/analytics", "/reports"],
      Settings: ["/settings"],
    });
  });

  it("gives every item a label and an icon, and no section is empty", () => {
    for (const s of NAV_SECTIONS) {
      expect(s.items.length).toBeGreaterThan(0);
      for (const i of s.items) {
        expect(i.label.trim().length).toBeGreaterThan(0);
        expect(i.icon.length).toBeGreaterThan(0);
      }
    }
  });

  it("keeps URLs unchanged: every nav href still has its page file", () => {
    for (const h of allHrefs) expect(existsSync(join(process.cwd(), "src/app", h, "page.tsx"))).toBe(true);
  });

  it("leaves the bottom nav as Home, Transactions, quick add, Budget, More", () => {
    expect(BOTTOM_NAV).toEqual([
      { kind: "link", href: "/dashboard", label: "Home", icon: "LayoutDashboard" },
      { kind: "link", href: "/transactions", label: "Transactions", icon: "ArrowLeftRight" },
      { kind: "quick-add", label: "Add transaction" },
      { kind: "link", href: "/budget", label: "Budget", icon: "Wallet" },
      { kind: "more", label: "More" },
    ]);
  });

  it("has exactly five bottom slots with quick add in the centre and More last", () => {
    expect(BOTTOM_NAV).toHaveLength(5);
    expect(BOTTOM_NAV.map((i) => i.kind)).toEqual(["link", "link", "quick-add", "link", "more"]);
    expect(BOTTOM_NAV[2].kind).toBe("quick-add");
    expect(BOTTOM_NAV[4].label).toBe("More");
  });

  it("points the bottom links at Home, Transactions and Budget, all present in the grouped menu", () => {
    const links = BOTTOM_NAV.filter((i) => i.kind === "link");
    expect(links.map((i) => (i.kind === "link" ? i.href : ""))).toEqual(["/dashboard", "/transactions", "/budget"]);
    for (const l of links) if (l.kind === "link") expect(allHrefs).toContain(l.href);
  });

  it("gives every slot a non-empty accessible label", () => {
    for (const i of BOTTOM_NAV) expect(i.label.trim().length).toBeGreaterThan(0);
  });
});

describe("isActiveRoute", () => {
  it("matches the exact path", () => {
    expect(isActiveRoute("/budget", "/budget")).toBe(true);
    expect(isActiveRoute("/dashboard", "/transactions")).toBe(false);
  });

  it("matches nested routes by prefix on a segment boundary", () => {
    expect(isActiveRoute("/transactions/abc", "/transactions")).toBe(true);
    expect(isActiveRoute("/budget/2025/12", "/budget")).toBe(true);
  });

  it("does not match a sibling that merely shares a string prefix", () => {
    expect(isActiveRoute("/budgets", "/budget")).toBe(false);
    expect(isActiveRoute("/net-worth", "/net")).toBe(false);
  });

  it("ignores trailing slashes, query strings and hashes", () => {
    expect(isActiveRoute("/budget/", "/budget")).toBe(true);
    expect(isActiveRoute("/budget", "/budget/")).toBe(true);
    expect(isActiveRoute("/transactions?new=1", "/transactions")).toBe(true);
    expect(isActiveRoute("/dashboard#stat-cards", "/dashboard")).toBe(true);
  });

  it("only matches the root for the root href", () => {
    expect(isActiveRoute("/", "/")).toBe(true);
    expect(isActiveRoute("/dashboard", "/")).toBe(false);
  });

  it("is false for a missing pathname", () => {
    expect(isActiveRoute(null, "/budget")).toBe(false);
    expect(isActiveRoute(undefined, "/budget")).toBe(false);
    expect(isActiveRoute("", "/budget")).toBe(false);
  });
});

describe("isEditableTarget", () => {
  it("treats text controls and contenteditable as editable", () => {
    for (const tag of ["INPUT", "textarea", "Select"]) expect(isEditableTarget(el(tag))).toBe(true);
    expect(isEditableTarget(el("DIV", { isContentEditable: true }))).toBe(true);
    expect(isEditableTarget(el("DIV", { getAttribute: (n) => (n === "role" ? "textbox" : null) }))).toBe(true);
    expect(isEditableTarget(el("DIV", { getAttribute: (n) => (n === "role" ? "combobox" : null) }))).toBe(true);
  });

  it("treats buttons, links, body and null as not editable", () => {
    expect(isEditableTarget(el("BUTTON"))).toBe(false);
    expect(isEditableTarget(el("A"))).toBe(false);
    expect(isEditableTarget(el("BODY"))).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});

describe("isQuickAddShortcut", () => {
  it("fires on a plain n outside inputs", () => {
    expect(isQuickAddShortcut(key())).toBe(true);
    expect(isQuickAddShortcut(key({ target: el("BUTTON") }))).toBe(true);
  });

  it("does not fire while typing in an input, textarea, select or contenteditable", () => {
    expect(isQuickAddShortcut(key({ target: el("INPUT") }))).toBe(false);
    expect(isQuickAddShortcut(key({ target: el("TEXTAREA") }))).toBe(false);
    expect(isQuickAddShortcut(key({ target: el("SELECT") }))).toBe(false);
    expect(isQuickAddShortcut(key({ target: el("DIV", { isContentEditable: true }) }))).toBe(false);
  });

  it("ignores other keys and modified presses", () => {
    expect(isQuickAddShortcut(key({ key: "m" }))).toBe(false);
    expect(isQuickAddShortcut(key({ key: "N", shiftKey: true }))).toBe(false);
    expect(isQuickAddShortcut(key({ ctrlKey: true }))).toBe(false);
    expect(isQuickAddShortcut(key({ metaKey: true }))).toBe(false);
    expect(isQuickAddShortcut(key({ altKey: true }))).toBe(false);
  });

  it("ignores auto-repeat, IME composition and already-handled events", () => {
    expect(isQuickAddShortcut(key({ repeat: true }))).toBe(false);
    expect(isQuickAddShortcut(key({ isComposing: true }))).toBe(false);
    expect(isQuickAddShortcut(key({ defaultPrevented: true }))).toBe(false);
  });
});
