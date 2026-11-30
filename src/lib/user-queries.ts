import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "./prisma";

/** Anything that can run a tagged raw query: the global client or an interactive-transaction `tx`. */
export type RawClient = Pick<PrismaClient, "$queryRaw">;

export interface LoginUser {
  id: string;
  name: string;
  email: string;
  password: string;
}

export interface NewUser {
  id: string;
  name: string;
  email: string;
}

/**
 * Exact match on lower("email"). `email` must already be normalised (trimmed, lowercased).
 *
 * Not `findFirst({ mode: "insensitive" })`: Prisma compiles that to ILIKE without escaping,
 * so `_` and `%` in an address act as wildcards (john_doe@x.com would match johnxdoe@x.com).
 * Oldest row wins, which is deterministic for legacy mixed-case duplicates.
 * Selects only the columns auth needs, so it works before the tokenVersion migration.
 */
export async function findUserByEmail(
  normalisedEmail: string,
  db: RawClient = prisma
): Promise<LoginUser | null> {
  const rows = await db.$queryRaw<LoginUser[]>`
    SELECT "id", "name", "email", "password" FROM "User"
    WHERE lower("email") = ${normalisedEmail}
    ORDER BY "createdAt" ASC
    LIMIT 1
  `;
  return rows[0] ?? null;
}

/**
 * Insert a user with a raw query. A Prisma `create` always writes every scalar column
 * (tokenVersion @default(0)) even with `select`, so it fails with P2022 until migration 4 runs.
 * Here tokenVersion is omitted: the column default (0) applies when the column exists, and the
 * insert still works when it does not. id/createdAt/updatedAt are what Prisma would have set
 * (uuid, now() in UTC; @updatedAt is client-side so it is set explicitly).
 *
 * Pass a transaction client as `db` to create the user atomically with follow-up writes.
 */
export async function createUser(
  data: { name: string; email: string; passwordHash: string },
  db: RawClient = prisma
): Promise<NewUser> {
  const rows = await db.$queryRaw<NewUser[]>`
    INSERT INTO "User" ("id", "name", "email", "password", "createdAt", "updatedAt")
    VALUES (
      ${randomUUID()},
      ${data.name},
      ${data.email},
      ${data.passwordHash},
      (now() AT TIME ZONE 'UTC'),
      (now() AT TIME ZONE 'UTC')
    )
    RETURNING "id", "name", "email"
  `;
  const row = rows[0];
  if (!row) throw new Error("user insert returned no row");
  return row;
}

/**
 * True for a unique-constraint violation. A raw-query violation may surface as P2002, or as
 * P2010 whose meta carries either the adapter's mapped cause
 * (driverAdapterError.cause.kind === "UniqueConstraintViolation", what @prisma/adapter-pg
 * produces for real Postgres) or the raw Postgres code 23505.
 */
export function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const code = (err as { code?: unknown }).code;
  if (code === "P2002") return true;
  if (code !== "P2010") return false;
  const meta = (err as { meta?: { driverAdapterError?: { cause?: { kind?: unknown } } } }).meta;
  if (meta?.driverAdapterError?.cause?.kind === "UniqueConstraintViolation") return true;
  try {
    return JSON.stringify((err as { meta?: unknown }).meta ?? {}).includes("23505");
  } catch {
    return false;
  }
}
