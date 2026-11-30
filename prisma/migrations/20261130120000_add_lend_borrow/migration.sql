-- Adds LendBorrowTransaction (present in schema.prisma, missing from earlier migrations).
-- Idempotent: the live database may already contain these objects (created via `prisma db push`).

-- CreateEnum
DO $$
BEGIN
    CREATE TYPE "LendBorrowType" AS ENUM ('lent', 'borrowed');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END
$$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "LendBorrowTransaction" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "person" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "type" "LendBorrowType" NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'cash',
    "date" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LendBorrowTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LendBorrowTransaction_userId_idx" ON "LendBorrowTransaction"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LendBorrowTransaction_person_idx" ON "LendBorrowTransaction"("person");
