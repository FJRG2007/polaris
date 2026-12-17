# BUG-0411: Drive video previews came back slowly, videos started late and seeking misbehaved

- Area: Drive, video tiles and the player
- Status: Fixed, not exercised against a real storage
- Reported: 2026-12-17 (owner)
- Where: `dashboard/apps/web/src/app/(app)/drive/entry-thumbnail.tsx`, `lib/drive/video-still.ts`, `app/api/drive/download/route.ts`, `app/api/s/[token]/download/route.ts`, `lib/http-range.ts`, `dashboard/packages/storage/src/drivers/smb.ts`

## Seen

1. In a folder of videos, opening one and closing the player took a while to put
   the previews back.
2. Short videos took long to start.
3. Seeking forward did not jump straight there.

## Cause

1. A video's tile frame is taken in the browser (a detached `<video>` seeked and
   drawn onto a canvas) and was held only in the tile's React state. Opening the
   player unmounts the grid, so every tile came back as an icon and opened its
   file again. Nothing was shared or bounded either: a folder of clips opened
   every clip at once, and two tiles for the same file drew it twice. The
   pictures the server draws for images were cached for a year, but a remounted
   tile still showed the icon until the image decoded again.
2. and 3. Both download routes read the range with `/^bytes=(\d+)-(\d*)$/`:
   - A suffix range (`bytes=-N`, how a phone recording's index at the end of the
     file is read) did not match, so the whole file was streamed with a 200. The
     player had to wait for or discard the entire file before it could start.
   - An end past the file was not clamped, a start past the end was not a 416,
     and `If-Range` was ignored.
   - The SMB driver declared `randomRead: false` and ignored the range, so on an
     SMB storage every range request, every seek included, was answered with the
     whole file from its first byte and a 200, which a player cannot seek with.
   - The route awaited an audit write before opening the file on every read, and
     every seek is a read.
   - A public share counted and logged every range request as a download, so one
     seek spent a capped link's download.

## Fix

- `lib/drive/video-still.ts` keeps each frame by the file's address and version
  (modification time and size), in memory, bounded to 400 frames and 10 minutes,
  and forgotten when the account is forgotten (`forgetAccountTraces`). A tile
  reads it in its first render, so a returning folder paints with no icon. Frames
  in flight are shared, at most 3 are drawn at once, a draw still waiting when
  its tile has gone is dropped, and a file that could not be drawn is left alone
  for a minute. A picture the server drew is remembered as arrived so its tile
  renders the image at once.
- `lib/http-range.ts` gains `planRead`, `validatorsOf` and `ifRangeHolds`; both
  download routes use them: suffix, open ended and clamped ranges answer 206 with
  `Content-Range` and `Content-Length`, an unsatisfiable start answers 416 with
  `Content-Range: bytes */size`, `ETag` and `Last-Modified` are sent and
  `If-Range` is honored.
- The SMB driver passes `start` and `end` to the client's `createReadStream` and
  declares `randomRead: true`.
- The Drive route no longer waits for the audit write of a preview or a seek (a
  failure is logged); a plain download is still recorded before it starts.
- On a public share a seek of a preview is not counted again, only on a link with
  no download cap. On a capped link and for attachments every read counts, so a
  `Range` header cannot get around the cap.

## Verified

`download-range.test.ts` runs the real Drive route over a driver holding real
bytes (206 body, suffix, clamp, 416, `If-Range`, no wait on the audit write);
`http-range-plan.test.ts`, `video-still.test.ts` and `entry-thumbnail.test.tsx`
cover the planner, the frame cache and a remounted tile. The existing download
audit, inline script and share thumbnail route tests pass unchanged apart from a
`modifiedAt` in their stat mock. They were run with a stripped-down vitest config
because the shared environment cannot run the repository's setup files.

## Not verified

- The SMB range read against a real server: the client's offset and length
  handling was read, not run.
- Playback in a browser, and the time a real NAS takes to a first frame.
- The frame cache is memory only, so a full page reload still draws the frames
  again. Encrypted folders have no video previews and were not changed.
- The full web test suite and a typecheck of the whole app.

## If it happens again

Record the storage type, the request headers of the slow `/api/drive/download`
(`Range`, `If-Range`) and the status and `Content-Range` that came back.
