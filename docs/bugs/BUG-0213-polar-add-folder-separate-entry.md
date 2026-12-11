# BUG-0213: Polar's "Add folder" was a separate entry beside "Add files or photos"

- Area: Polar; composer, attachments
- Status: Fixed
- Reported: 2026-12-01 (owner)

## Seen

The "+" in Polar's composer offered "Add files or photos" (the shared picker:
this computer, Drive, an address, the camera, the web) and, under it, a
separate "Add folder" that opened the browser's own folder chooser. Somebody
in the picker looking for a folder found none there, and had to close it and
go back to the menu for a second entry.

## Cause

The shared picker (`apps/web/src/components/file-picker/file-picker-dialog.tsx`)
took single files only, so `composer-plus-menu.tsx` kept a raw
`<input webkitdirectory>` of its own behind a second menu entry.

## Changed

- `file-picker-dialog.tsx`: a `folders` option. With it, the Upload tab offers
  "Choose a folder" under the drop zone, a `webkitdirectory` input whose files
  go through the same `fromComputer` as chosen files, so each keeps its
  `webkitRelativePath`. Offered only where the browser reads
  `webkitdirectory` (every desktop browser), and never to a picker that keeps
  files local, is storage-only, or takes one file.
- `choose-files-dialog.tsx`, `use-choose-files.tsx`: pass `folders` through.
- `components/polar/composer-plus-menu.tsx`: "Add files or photos" asks the
  picker for folders too; the "Add folder" entry and its raw input are gone.
  Ctrl+U and `/file` open the same picker. Limits, accepted types and
  drag-and-drop are unchanged: a folder's files reach the composer's
  `onFiles` exactly as the old entry handed them over.
- `plus.folder` removed from `messages/*/polar.json`; `files.chooseFolder`
  added to `messages/*/components.json` (en-US, es-ES).
- `test/components/raw-file-inputs.test.ts`: the composer is off the list of
  files allowed a raw file input.

This follows ChatGPT, whose "+" has one "Add photos & files" entry
(https://openai.com/academy/working-with-files).

## Verified

- `test/polar/composer-attach-folders.test.tsx`: the picker offers a folder
  only when asked and hands back every file with its path; Polar's menu has no
  folder entry and no raw file input; a folder chosen from its picker reaches
  `onFiles` as the same `File`s. The Polar cases fail against the old menu.
- The existing picker, raw-file-input and i18n guard tests pass.

## Not verified

- A real folder chosen in a browser: no browser was driven on the development
  machine.
- A folder off Drive: the picker's Drive tabs open folders rather than choose
  them, as before; the old entry offered only this computer's folders.

## If it comes back

A second folder entry in the "+" menu: the raw-file-input test fails if the
composer gets its own file input again.
