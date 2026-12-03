# BUG-0236: Chat drew every picture from the full-size original

- Area: Chat, performance (Android app)
- Status: Fixed, watching
- Reported: 2026-12-01 (owner: the Android app is slow in general, chat especially)
- Location: dashboard/apps/web/src/lib/chat/picture-preview.ts,
  dashboard/apps/web/src/lib/chat/attachment-preview.ts,
  dashboard/apps/web/src/app/api/chat/attachments/[attachmentId]/route.ts,
  dashboard/apps/web/src/app/(app)/chat/message-list.tsx,
  dashboard/apps/web/src/app/(app)/chat/shared-media.tsx,
  dashboard/apps/web/src/app/(app)/chat/forum-view.tsx

## Seen

Conversations with photographs stutter while scrolling on a mid-range phone, and
the app is slow in general.

## Cause (confirmed in code)

A bubble is at most 320 CSS pixels wide (`PICTURE_BOX`), but its `<img>` pointed
at `/api/chat/attachments/<id>`, the original file. A phone photograph is about
4032x3024 and several megabytes: every picture in the window was downloaded whole
and decoded into ~46 MiB of bitmap, eagerly (no `loading="lazy"`), for every
picture in the up-to-200-message window. The shared-media grid and the forum
tiles did the same for tiles a few dozen pixels wide.

## Changed

- `?preview=1` on the attachment route answers a WebP at most 960 px on its
  longest side (the widest bubble at 3x density), made once through Drive's
  thumbnail cache and drawing queue (`thumbnailFor`, which gained an `edge`
  argument; Drive's grid still uses 256). Asked after the same access, history
  and view-once checks as the file itself. Anything a preview cannot stand in for
  answers the original: GIF and WebP (may be animated), SVG, a file borrowed from
  somebody's Drive (its owner may change it), one past the 40 MB image ceiling,
  one that cannot be read or drawn.
- The bubble asks for the preview when it is worth it (`wantsPreview`: not sealed,
  not borrowed, over 200 KB and larger than 960 px). The viewer, the download, the
  "keep" star and the offline copy still use the original; the service worker's
  offline fallback ignores the query string, so an offline bubble draws the kept
  original.
- A bubble whose size is known loads lazily. One with no measured size still
  loads at once, so a picture growing as it arrives never moves the lines under
  the reader.
- The shared-media grid and forum tiles ask for the preview too.

## Measured

`sharp` on a synthetic 4032x3024 JPEG (`scratchpad/preview-measure.mjs`):
decoded bitmap 46.5 MiB for the original against 2.6 MiB for the 960x720 preview
(18x less memory and decode work per picture); the preview was made in 74 ms on
the development machine, once per picture. Byte sizes depend on the photograph,
so the synthetic ones are not quoted.

## Tests

- `test/chat/picture-preview.test.ts`: which files ask for a preview.

## Not verified

On a real phone, and the route end to end (no database or storage on the
development machine): the preview being drawn, cached and served by a running
instance.
