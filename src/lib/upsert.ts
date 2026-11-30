/**
 * Merge server rows into a list by id: a row already in `list` is replaced in place,
 * unknown rows are put at the front (newest first, like addTransaction). Pure.
 */
export function upsertById<T extends { id: string }>(list: T[], incoming: T[]): T[] {
  if (incoming.length === 0) return list;
  const byId = new Map(incoming.map((row) => [row.id, row]));
  const seen = new Set<string>();
  const merged = list.map((row) => {
    const next = byId.get(row.id);
    if (next) seen.add(row.id);
    return next ?? row;
  });
  const added = incoming.filter((row) => !seen.has(row.id));
  // Same id twice in `incoming`: keep the last one.
  const uniqueAdded = [...new Map(added.map((row) => [row.id, row])).values()];
  return [...uniqueAdded.reverse(), ...merged];
}
