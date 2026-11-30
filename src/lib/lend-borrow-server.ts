import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  FALLBACK_CATEGORY_ID,
  LEND_BORROW_NOTE_MARKER,
  pairedTitle,
  pairedTransactionFields,
  pairedTransactionId,
  pairedTransactionPatch,
  pairedType,
  selectLegacyPair,
  type LendBorrowFields,
} from "@/lib/lend-borrow-pair";

/**
 * Server side of the lend/borrow <-> transaction pairing (T22). Every function takes the
 * interactive-transaction client, so the lend/borrow row and its paired Transaction are written
 * (or removed) atomically, and every query is scoped by `userId`.
 *
 * The pair is linked by a deterministic id (`pairedTransactionId`); entries created before T22
 * have a random paired id and are found by `findLegacyPairId` (rule in lend-borrow-pair.ts).
 *
 * Concurrency: update reads the entry, then writes it. Two simultaneous edits of the same entry
 * are last-writer-wins on both rows, the same as before; the pair stays consistent with
 * whichever write lands last for each field it touches.
 */

type Tx = Prisma.TransactionClient;

export interface LendBorrowCreateInput {
  id?: string;
  person: string;
  amount: number;
  type: "lent" | "borrowed";
  method?: string;
  date: string;
  note?: string;
  category?: string;
}

export type LendBorrowUpdateInput = Partial<Omit<LendBorrowCreateInput, "id">>;

/** The user's "Others" category when they have one (names are free text), else `cat-others`. */
async function resolveDefaultCategory(tx: Tx, userId: string): Promise<string> {
  const others = await tx.category.findFirst({
    where: { userId, name: { equals: "Others", mode: "insensitive" } },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return others?.id ?? FALLBACK_CATEGORY_ID;
}

/**
 * Id of the legacy (random id) paired transaction of `lb`, or null. Candidates are narrowed in
 * the database by marker, title (person and kind), type, amount and date, excluding transactions
 * that are the deterministic pair of a look-alike entry; `selectLegacyPair` then requires exactly
 * one and treats the match as ambiguous when a look-alike entry has no deterministic pair.
 */
async function findLegacyPairId(
  tx: Tx,
  userId: string,
  lb: LendBorrowFields & { id: string }
): Promise<string | null> {
  const lookalikes = await tx.lendBorrowTransaction.findMany({
    where: { userId, person: lb.person, type: lb.type, date: lb.date, amount: lb.amount, id: { not: lb.id } },
    select: { id: true, person: true, type: true, amount: true, date: true },
  });
  const lookalikePairIds = lookalikes.map((r) => pairedTransactionId(r.id));
  const present =
    lookalikePairIds.length > 0
      ? await tx.transaction.findMany({ where: { userId, id: { in: lookalikePairIds } }, select: { id: true } })
      : [];
  const candidates = await tx.transaction.findMany({
    where: {
      userId,
      id: { notIn: [pairedTransactionId(lb.id), ...lookalikePairIds] },
      date: lb.date,
      amount: lb.amount,
      type: pairedType(lb.type),
      title: pairedTitle(lb.type, lb.person),
      notes: { contains: LEND_BORROW_NOTE_MARKER },
    },
    select: { id: true, title: true, amount: true, type: true, date: true, notes: true },
    // Two are enough to know the match is ambiguous.
    take: 2,
  });
  return selectLegacyPair(candidates, lb, lookalikes, new Set(present.map((r) => r.id)))?.id ?? null;
}

/** Creates the lend/borrow row and its paired transaction in the caller's transaction. */
export async function createLendBorrowWithPair(tx: Tx, userId: string, input: LendBorrowCreateInput) {
  const { category, id: clientId, ...rest } = input;
  const id = clientId ?? randomUUID();
  const item = await tx.lendBorrowTransaction.create({ data: { ...rest, id, userId } });
  const paired = pairedTransactionFields(
    { person: item.person, amount: item.amount, type: item.type, method: item.method, date: item.date, note: item.note },
    category ?? (await resolveDefaultCategory(tx, userId))
  );
  await tx.transaction.create({ data: { ...paired, id: pairedTransactionId(id), userId } });
  return item;
}

/**
 * Updates the row and its pair. Returns null when the row does not exist for this user, else the
 * updated row and `pairedTransactionId`: the id of the transaction that was updated (the
 * deterministic one, or the legacy match) or null when none was touched. The client uses it to
 * reconcile its optimistic guess.
 */
export async function updateLendBorrowWithPair(
  tx: Tx,
  userId: string,
  id: string,
  input: LendBorrowUpdateInput
) {
  const old = await tx.lendBorrowTransaction.findFirst({ where: { id, userId } });
  if (!old) return null;

  const { category, ...fields } = input;
  const item =
    Object.keys(fields).length > 0
      ? await tx.lendBorrowTransaction.update({ where: { id, userId }, data: fields })
      : old;

  const patch = pairedTransactionPatch(old, { ...fields, category });
  let touchedId: string | null = null;
  if (Object.keys(patch).length > 0) {
    const detId = pairedTransactionId(id);
    const byId = await tx.transaction.updateMany({ where: { id: detId, userId }, data: patch });
    if (byId.count > 0) {
      touchedId = detId;
    } else {
      const legacyId = await findLegacyPairId(tx, userId, old);
      if (legacyId) {
        const r = await tx.transaction.updateMany({ where: { id: legacyId, userId }, data: patch });
        if (r.count > 0) touchedId = legacyId;
      }
    }
  }
  return { item, pairedTransactionId: touchedId };
}

/**
 * Deletes the row and its pair. Returns null when the row does not exist for this user, else
 * `pairedTransactionId`: the id of the transaction that was deleted, or null when none was.
 */
export async function deleteLendBorrowWithPair(
  tx: Tx,
  userId: string,
  id: string
): Promise<{ pairedTransactionId: string | null } | null> {
  const old = await tx.lendBorrowTransaction.findFirst({ where: { id, userId } });
  if (!old) return null;

  const gone = await tx.lendBorrowTransaction.deleteMany({ where: { id, userId } });
  if (gone.count === 0) return null;

  const detId = pairedTransactionId(id);
  const byId = await tx.transaction.deleteMany({ where: { id: detId, userId } });
  if (byId.count > 0) return { pairedTransactionId: detId };
  const legacyId = await findLegacyPairId(tx, userId, old);
  if (legacyId) {
    const r = await tx.transaction.deleteMany({ where: { id: legacyId, userId } });
    if (r.count > 0) return { pairedTransactionId: legacyId };
  }
  return { pairedTransactionId: null };
}
