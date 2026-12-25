# BUG-0457: A found connection turned into another one while searching

- Area: Polar, AI providers, Add connection
- Status: Fixed, watching
- Reported: 2026-12-25 (owner)
- Where: `dashboard/apps/web/src/components/model-keys/add-connection.tsx`

## Seen

- Typing "chatgpt" showed "ChatGPT plan", then it was gone and "OpenAI" stood
  in its place. The same with other searches.

## Cause

The list is grouped from what the page holds, then grouped again when the
server's catalog page arrives. A lone plan is named as itself; once the maker's
key row arrives, both are one entry named after the maker, which does not say
what was typed. Entries with a sign-in could also change order, since they
followed the order of the catalog rows.

## Changed

While searching, an entry whose name does not match keeps the name and logo of
the way in that does; the maker's other ways are listed under it. Entries with
a sign-in, cloud or agent follow the order the page offers them.

## Verified

Component test: search, answer the catalog with the maker's row, the entry is
still there. Fails without the fix. Not exercised against a running deployment.

## If it happens again

The query, and the entry's name before and after the catalog answered.
