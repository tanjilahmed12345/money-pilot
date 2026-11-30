export type SkeletonVariant = "dashboard" | "list" | "cards" | "charts" | "generic";

const VARIANTS: Record<string, SkeletonVariant> = {
  dashboard: "dashboard",
  transactions: "list",
  goals: "cards",
  budget: "cards",
  "net-worth": "cards",
  analytics: "charts",
  reports: "charts",
};

// Maps a pathname to the skeleton shown while data hydrates. Only the first path
// segment matters, so "/transactions/x" and "/transactions/" both resolve to "list".
export function getSkeletonVariant(pathname: string | null | undefined): SkeletonVariant {
  if (!pathname) return "generic";
  const first = pathname.split(/[?#]/)[0].split("/").filter(Boolean)[0]?.toLowerCase();
  if (!first) return "dashboard"; // "/" redirects to /dashboard
  return Object.hasOwn(VARIANTS, first) ? VARIANTS[first] : "generic";
}
