-- Custom data migration: name every nameless account after its first order's
-- recipient, by checkout's own rule (step 7 of `createOrder`,
-- `UserDao.fillBlankName`), for the accounts that ordered before it:
--
--   · only a name that is exactly '' is filled; a set name is never touched;
--   · the FIRST order wins (oldest created_at, then id), in any status — a
--     cancelled order's recipient was still typed by the shopper;
--   · an order whose recipient has nothing visible in it (whitespace, NBSP and
--     the zero-width/direction marks, all built with chr(), never typed) is
--     passed over;
--   · the name is stored trimmed of whitespace and NBSP.
--
-- Accounts with no such order keep ''. Pinned by
-- src/db/seed/account-name-migration.integration.test.ts.
UPDATE "user" AS u
SET
  "name" = regexp_replace(
    first_order."recipient_name",
    '^[[:space:]' || chr(160) || ']+|[[:space:]' || chr(160) || ']+$',
    '',
    'g'
  ),
  "updated_at" = now()
FROM (
  SELECT DISTINCT ON ("user_id") "user_id", "recipient_name"
  FROM "orders"
  WHERE "recipient_name" ~ (
    '[^[:space:]' || chr(160) || chr(8203) || chr(8204) || chr(8205)
      || chr(8206) || chr(8207) || chr(65279) || ']'
  )
  ORDER BY "user_id", "created_at", "id"
) AS first_order
WHERE first_order."user_id" = u."id"
  AND u."name" = '';
