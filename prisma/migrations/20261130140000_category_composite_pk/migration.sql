-- Category ids become per-user: PRIMARY KEY ("id") -> PRIMARY KEY ("userId", "id").
-- Lets every user own the default ids ("cat-food", ...) that the client hardcodes.
-- Idempotent: a no-op if the primary key is already ("userId", "id").
-- Existing rows are unaffected ("id" was globally unique, so ("userId", "id") is too).
-- The table is small and the ALTERs run inside one DO block (one transaction); the
-- ACCESS EXCLUSIVE lock is held only for the duration of the index rebuild.
-- Old code keeps working while this is pending or after it ran: every query it
-- issues is a plain WHERE "userId" = $1 AND "id" = $2.
--
-- Rollback (only if no user has two categories sharing an id, otherwise it fails):
--   ALTER TABLE "Category" DROP CONSTRAINT "Category_pkey";
--   ALTER TABLE "Category" ADD CONSTRAINT "Category_pkey" PRIMARY KEY ("id");

-- AlterTable
DO $$
DECLARE
    pk_name text;
    pk_cols text;
BEGIN
    SELECT c.conname,
           (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
              FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
      INTO pk_name, pk_cols
      FROM pg_constraint c
     WHERE c.conrelid = '"Category"'::regclass
       AND c.contype = 'p';

    IF pk_cols IS DISTINCT FROM 'userId,id' THEN
        IF pk_name IS NOT NULL THEN
            EXECUTE format('ALTER TABLE "Category" DROP CONSTRAINT %I', pk_name);
        END IF;
        ALTER TABLE "Category" ADD CONSTRAINT "Category_pkey" PRIMARY KEY ("userId", "id");
    END IF;
END
$$;

-- CreateIndex
-- Kept to match schema.prisma (@@index([userId])); already present on databases built
-- from the earlier migrations.
CREATE INDEX IF NOT EXISTS "Category_userId_idx" ON "Category"("userId");
