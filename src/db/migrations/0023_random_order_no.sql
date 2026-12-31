-- New orders draw a random six-digit number instead of counting up, so an order
-- number no longer tells a shopper how many orders the shop has taken. Existing
-- orders keep their numbers (already sent in SMS); the column stays unique, and
-- OrderDao.create draws again on a clash. The serial's sequence is dropped once
-- the default no longer reads it.
ALTER TABLE "orders" ALTER COLUMN "order_no" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "order_no" SET DEFAULT (100000 + floor(random() * 900000))::bigint;--> statement-breakpoint
DROP SEQUENCE IF EXISTS "orders_order_no_seq";
