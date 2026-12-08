-- When losing a UPS is due to be told, while it is held back so a daemon or
-- driver restart does not alarm anybody. Null on every existing UPS, which
-- reads as "already told": an outage in progress when this lands ends the way
-- it would have before. Additive; reversed by dropping the column.
ALTER TABLE "Ups" ADD COLUMN IF NOT EXISTS "commNoticeAt" TIMESTAMP(3);
