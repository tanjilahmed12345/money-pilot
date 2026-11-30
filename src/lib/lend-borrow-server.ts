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
 * the database by marker, title, type, amount and date, excluding transactions that are the
 * deterministic pair of another entry; `selectLegacyPair` then requires exactly one.
 */
async function findLegacyPairId(
  tx: Tx,
  userId: string,
  lb: LendBorrowFields & { id: string }
): Promise<string | null> {
  const lookalikes = await tx.lendBorrowTransaction.findMany({
    where: { userId, date: lb.date, amount: lb.amount, id: { not: lb.id } },
    select: { id: true },
  });
  const claimed = [pairedTransactionId(lb.id), ...lookalikes.map((r) => pairedTransactionId(r.id))];
  const candidates = await tx.transaction.findMany({
    where: {
      userId,
      id: { notIn: claimed },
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
  return selectLegacyPair(candidates, lb, lookalikes.map((r) => r.id))?.id ?? null;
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

/** Updates the row and its pair. Returns null when the row does not exist for this user. */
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
  if (Object.keys(patch).length > 0) {
    const byId = await tx.transaction.updateMany({
      where: { id: pairedTransactionId(id), userId },
      data: patch,
    });
    if (byId.count === 0) {
      const legacyId = await findLegacyPairId(tx, userId, old);
      if (legacyId) await tx.transaction.updateMany({ where: { id: legacyId, userId }, data: patch });
    }
  }
  return item;
}

/** Deletes the row and its pair. Returns false when the row does not exist for this user. */
export async function deleteLendBorrowWithPair(tx: Tx, userId: string, id: string): Promise<boolean> {
  const old = await tx.lendBorrowTransaction.findFirst({ where: { id, userId } });
  if (!old) return false;

  const gone = await tx.lendBorrowTransaction.deleteMany({ where: { id, userId } });
  if (gone.count === 0) return false;

  const byId = await tx.transaction.deleteMany({ where: { id: pairedTransactionId(id), userId } });
  if (byId.count === 0) {
    const legacyId = await findLegacyPairId(tx, userId, old);
    if (legacyId) await tx.transaction.deleteMany({ where: { id: legacyId, userId } });
  }
  return true;
}
