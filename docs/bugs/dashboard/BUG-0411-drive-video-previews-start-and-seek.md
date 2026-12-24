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
  and forgotten when the account is forgotten (`forgetAccountTraces`). The same frames are also kept on the device in Cache
  Storage (`lib/drive/still-store.ts`, key: account, address, version), so a reload
  or a new tab does not redraw the folder: 500 frames, 64 KB each, 7 days, oldest
  dropped first (swept on a page's first stored frame and every 20 after), cleared on sign-out and account switch, memory only on public
  shares, never for an encrypted drive, and never for a path under an access lock
  (the route answers `x-polaris-gated` to a frame's one-byte check). A browser
  without the store falls back to memory. A tile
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
- Both routes answer a file with `Cache-Control: private, no-cache`. The addresses
  name no version, so with `Last-Modified` alone a browser would reuse an edited,
  locked or revoked file without asking.
- On a public share one playback of a preview spends one download, on a capped link
  too, and the last one a cap allows can still be seeked by the visitor who spent
  it. A request without a `Range`, an attachment and, on a capped link, a visitor
  who has not opened the file always count, so a `Range` header cannot get around
  the cap. The rules are under "Cost before the first byte of a seek".

## The player, read

- The viewer hands `<video>` the direct address at once (`file-viewer.tsx`
  `FilePreview`, `driveByteUrl`): no action, stat or probe before it. `src` does
  not change on a re-render, and the element is remounted only when the file
  does (`key` on the file in `FileViewer`, `key={src}` in `media-player.tsx`).
  The viewer now asks for `preload="auto"`, since opening it is the intent to
  watch; the default elsewhere stays `metadata`.
- The Drive grid is not unmounted when the viewer opens: it is hidden with CSS
  (`files-view.tsx`, `viewerTarget && "hidden"`), so tiles of the plain grid keep
  their state. The photo grid's virtualizer measures a hidden box, drops its
  rows and loses its scroll, so its tiles do remount on return, which is what the
  frame cache covers. Closing does not refetch the listing: the load effect in
  `drive-explorer.tsx` depends on the location, not on the viewer.
- No overlay state is attached to the Drive player, so the time and spinner do
  not fight a seek. The duration repair seeks only for a file with no duration.
- Aborts: a canceled response body cancels the driver stream and returns the
  lease (`pipeThenDispose`, covered by `download-stream.test.ts`); the local,
  SFTP (ssh2) and SMB streams close their handle on destroy and S3's fetch body
  aborts. Read, not run against a real storage.

## Cost before the first byte of a seek

Session, `drive.read` permission, authorization with the lock check, driver
lease, `stat`, audit write, `readStream` (an SMB open). Changed: the permission
and authorization are now asked together, the audit write no longer waits, and a
seek reuses the `stat` of the request a few seconds before (`lib/drive/range-reads.ts`).
A request with an `If-Range` always asks for a fresh one, and anything Polaris
writes, moves or deletes on a storage forgets those held. A file replaced from
outside Polaris can still be described by its old `stat` for up to 5 seconds, to a
request without `If-Range`.
Authorization is not remembered: the test refuses the next seek once access is
withdrawn. The session, the authorization and the open stay per request.

On a capped public link a preview with a `Range` is not counted again when the
same visitor (hashed address and browser) already spent a download on that file and
is still playing it: up to 10 minutes after the last bytes sent, and never more than
6 hours after the download was counted. The same mark lets that visitor's ranges
through once the cap is used up; every other rule of the link (revoked, expired,
hours, address, account, password) is still checked. A request without a range, an
attachment and a new visitor are always counted. On a link with no cap a range past
the first byte is never counted, but one from a visitor who has not opened the file
is written to the access log, at most once every 10 minutes. There is no visitor cookie to key on, so this is the hashed
address and browser the share log already uses.

## Verified

`download-range.test.ts` runs the real Drive route over a driver holding real
bytes (206 body, suffix, clamp, 416, `If-Range`, no wait on the audit write);
`http-range-plan.test.ts`, `video-still.test.ts` and `entry-thumbnail.test.tsx`
cover the planner, the frame cache and a remounted tile. `smb-range.test.ts`
runs the SMB driver against a fake session and confirms a seek's `start` and
`end` reach the client's `createReadStream` and that `randomRead` is declared
true. The existing download audit, inline script and share thumbnail route
tests pass unchanged apart from a `modifiedAt` in their stat mock. They were
run with a stripped-down vitest config because the shared environment cannot
run the repository's setup files.

## Not verified

- The SMB range read against a real server: the fake session shows the driver
  passes the right offsets through, but a real SMB server's answer to a
  mid-file, open-ended or past-the-end request was not run.
- Playback in a browser, and the time a real NAS takes to a first frame.
- Encrypted folders have no video previews and were not changed.
- The full web test suite. A typecheck of the touched source files showed no
  error in them; the whole app runs out of memory here and the stale environment
  reports thousands elsewhere.
- Cache Storage in a real browser (the tests use a fake), and the one-byte
  `x-polaris-gated` check against a locked folder.

## If it happens again

Record the storage type, the request headers of the slow `/api/drive/download`
(`Range`, `If-Range`) and the status and `Content-Range` that came back.
