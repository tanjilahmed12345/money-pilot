import type { LiabilityType } from "@/types";

/**
 * Prisma's enum key for the "other" liability is `other_liability` (`@map("other")`), so reads
 * return `other_liability` while the client type, the UI options and the API contract use
 * "other". Every read path normalises through here; writes go through the zod transform in
 * validation.ts. Unknown values pass through unchanged so a bad row is visible, not hidden.
 */
export function liabilityTypeToClient(type: string): LiabilityType {
  return (type === "other_liability" ? "other" : type) as LiabilityType;
}

/** Map a liability row from the database to the client shape (type "other"). */
export function liabilityToClient<T extends { type: string }>(
  row: T
): Omit<T, "type"> & { type: LiabilityType } {
  return { ...row, type: liabilityTypeToClient(row.type) };
}
