-- Accounts no probe could ask were put a week out with nothing recorded: ask
-- them on the first run after the update.
UPDATE "UserModelKey" SET "probeDueAt" = NULL WHERE "probedAt" IS NULL;
