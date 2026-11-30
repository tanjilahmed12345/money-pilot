-- Category ids become per-user: PRIMARY KEY ("id") -> PRIMARY KEY ("userId", "id").
-- Lets every user own the default ids ("cat-food", ...) that the client hardcodes.
-- Idempotent: a no-op if the primary key is already ("userId", "id").
-- Existing rows are unaffected ("id" was globally unique, so ("userId", "id") is too).
-- The table is small and the ALTERs run inside one DO block (one transaction); the
-- ACCESS EXCLUSIVE lock is held only for the duration of the index rebuild.
--
-- Deploy order: run this migration BEFORE the code that seeds per-user categories ships.
-- The new queries are plain WHERE "userId" = $1 AND "id" = $2, so they run on the old
-- schema too, but without this migration users after the first get no default categories
-- (the seeds skip the colliding ids) and /api/reset and /api/categories/reset return 409
-- (they roll back, so no data is lost).
--
-- Rollback: the rollback fails if any id is shared between users (e.g. both own
-- cat-food) -- delete/rename the duplicates first. Re-running this migration afterwards
-- is safe.
--   BEGIN;
--   ALTER TABLE "Category" DROP CONSTRAINT "Category_pkey";
--   ALTER TABLE "Category" ADD CONSTRAINT "Category_pkey" PRIMARY KEY ("id");
--   COMMIT;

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
