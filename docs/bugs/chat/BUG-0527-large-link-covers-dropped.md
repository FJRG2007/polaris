---
id: BUG-0527
title: A shared TikTok shows no picture when its cover is over 2 MB
status: fixed
area: chat / link cards
location: dashboard/apps/web/src/lib/chat/link-preview.ts
reported: 2026-12-31
fixed: 2026-12-31
fix_commit: "fix(chat): a link card's large cover is shrunk to card size instead of refused"
---

## What was seen

Reported by the operator: TikToks sent in a chat still showed their card with no
picture behind it.

## Cause (confirmed on the deployment)

The card rows had a cover and the cover answered from the server (`200 image/png`),
but one cover was 2,448,421 bytes: TikTok hands out the original frame as a PNG for
some videos. `previewImage` read at most 2 MB of a picture and returned nothing
past that, so `/api/chat/links/<id>/image` answered 404 and the card stayed empty.

## Fix

A picture is now read up to 16 MB. Up to 512 KB it is served as sent; anything
larger is redrawn at card size (1080 px wide, WebP) before it is served, with a
50-megapixel ceiling on what is decoded at all. A picture that cannot be read
still leaves the card without one, as before.

Regression test: `test/chat/link-preview.test.ts` ("over half a megabyte is
shrunk to card size instead of refused").
