/**
 * Navigation config and pure helpers. Kept free of React so the config and the route matching can be
 * unit tested in the node environment. Icons are looked up by key in components/shared/nav-icons.tsx.
 */

export interface NavItem {
  href: string;
  label: string;
  icon: string;
}

export interface NavSection {
  /** Stable key, also used to build element ids for the section heading. */
  id: string;
  title: string;
  items: NavItem[];
}

/**
 * Grouped navigation shown in the desktop sidebar and the mobile slide-over ("More"): six sections,
 * twelve pages. Section order and item order are the display order. URLs are unchanged by the grouping.
 * T40 will add an Accounts page, under Money or Wealth.
 */
export const NAV_SECTIONS: NavSection[] = [
  {
    id: "home",
    title: "Home",
    items: [
      { href: "/dashboard", label: "Dashboard", icon: "LayoutDashboard" },
      { href: "/calendar", label: "Calendar", icon: "CalendarDays" },
    ],
  },
  {
    id: "money",
    title: "Money",
    items: [
      { href: "/transactions", label: "Transactions", icon: "ArrowLeftRight" },
      { href: "/recurring", label: "Recurring", icon: "Repeat" },
      { href: "/import", label: "Import CSV", icon: "Upload" },
    ],
  },
  {
    id: "plan",
    title: "Plan",
    items: [
      { href: "/budget", label: "Budget", icon: "Wallet" },
      { href: "/goals", label: "Goals", icon: "Target" },
    ],
  },
  {
    id: "wealth",
    title: "Wealth",
    items: [
      { href: "/net-worth", label: "Net Worth", icon: "TrendingUp" },
      { href: "/lend-borrow", label: "Lend & Borrow", icon: "HandCoins" },
    ],
  },
  {
    id: "insights",
    title: "Insights",
    items: [
      { href: "/analytics", label: "Analytics", icon: "BarChart3" },
      { href: "/reports", label: "Reports", icon: "FileText" },
    ],
  },
  {
    id: "settings",
    title: "Settings",
    items: [{ href: "/settings", label: "Settings", icon: "Settings" }],
  },
];

export type BottomNavItem =
  | { kind: "link"; href: string; label: string; icon: string }
  | { kind: "quick-add"; label: string }
  | { kind: "more"; label: string };

/** Mobile bottom bar (below lg): exactly five slots, with quick add in the centre. */
export const BOTTOM_NAV: BottomNavItem[] = [
  { kind: "link", href: "/dashboard", label: "Home", icon: "LayoutDashboard" },
  { kind: "link", href: "/transactions", label: "Transactions", icon: "ArrowLeftRight" },
  { kind: "quick-add", label: "Add transaction" },
  { kind: "link", href: "/budget", label: "Budget", icon: "Wallet" },
  { kind: "more", label: "More" },
];

function stripTrailingSlash(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

/**
 * True when `pathname` is `href` or a nested route below it ("/budget/2025" is under "/budget").
 * Matches on whole path segments, so "/budgets" is not under "/budget". Query and hash are ignored.
 */
export function isActiveRoute(pathname: string | null | undefined, href: string): boolean {
  if (!pathname) return false;
  const path = stripTrailingSlash(pathname.split(/[?#]/)[0]);
  const base = stripTrailingSlash(href.split(/[?#]/)[0]);
  if (base === "/") return path === "/";
  return path === base || path.startsWith(`${base}/`);
}

/** The structural slice of a KeyboardEvent the quick-add shortcut inspects. */
export interface ShortcutEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  target: ShortcutTargetLike | null;
}

export interface ShortcutTargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
}

const EDITABLE_ROLES = new Set(["textbox", "combobox", "searchbox", "spinbutton"]);

/** True when typing into this element would produce text, so single-key shortcuts must stay out of the way. */
export function isEditableTarget(target: ShortcutTargetLike | null): boolean {
  if (!target) return false;
  const tag = target.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  const role = target.getAttribute?.("role");
  return !!role && EDITABLE_ROLES.has(role);
}

/**
 * Whether a keydown should open quick add: a plain "n" (no Ctrl/Meta/Alt/Shift, not auto-repeat, not
 * mid-composition, not already handled) while focus is not in an editable control.
 */
export function isQuickAddShortcut(e: ShortcutEventLike): boolean {
  if (e.key !== "n") return false;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  if (e.repeat || e.isComposing || e.defaultPrevented) return false;
  return !isEditableTarget(e.target);
}
