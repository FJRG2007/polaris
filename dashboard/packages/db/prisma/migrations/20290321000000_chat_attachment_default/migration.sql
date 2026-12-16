-- Chat's biggest single file went from 25 MiB to 1 GiB by default. A scope an
-- admin saved before then carries the old default with it, written out by the
-- form whatever field was being changed, so it is moved along with everyone
-- else's. Only the exact old value is touched; a second run finds nothing to do.
UPDATE "Setting"
SET "value" = replace("value", '"maxAttachmentMib":25,', '"maxAttachmentMib":1024,')
WHERE "key" LIKE 'chat.rules.%'
  AND "value" LIKE '%"maxAttachmentMib":25,%';
