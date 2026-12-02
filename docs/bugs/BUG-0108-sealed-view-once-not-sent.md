# BUG-0108: A view-once message in an end-to-end encrypted chat is never sent

- Area: Chat (end-to-end encryption, view once)
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

In a sealed (MLS) conversation, a text sent as "View once" was shown on the
sender's screen as "Message - Opens only in the phone app", then failed with
"That could not be sent". The same message in a plain conversation goes.

## Cause

`sendSealedWithFiles` (`dashboard/apps/web/src/app/(app)/chat/send-with-files.ts`)
refused every message carrying a view-once choice before uploading anything
("files sent to be seen once are not sealed yet") and answered the generic
`notSent`, while the composer kept offering view once in sealed chats.

## Changed

Built the way WhatsApp describes its view once (end-to-end encrypted, so the
service cannot see it; https://blog.whatsapp.com/view-once-photos-and-videos-on-whatsapp),
without the weakness found in it (the blob stayed downloadable by any client for
two weeks; https://medium.com/@TalBeerySec/once-and-forever-whatsapps-view-once-functionality-is-broken-302a508390b0):

- The file is sealed in the sender's browser like any sealed file, with nothing
  else of it sealed beside it (no shape, blur or cover). Its key, digest and type
  travel only inside the MLS message. The sender's page keeps no copy.
- The sealed send carries only which uploads are view-once, their timer and the
  phone picker's camera/gallery flag (`send-sealed` `viewOnce`). The server marks
  those attachment rows exactly as the plain send does (`sealedViewOnce` in
  `lib/chat/e2ee/sealed-messages.ts`): timer, the sender's watermark setting kept
  with the file, never covered, camera only from the phone app.
- From there the plain path applies unchanged: the ordinary file route refuses
  the blob, `/once` hands it only to a phone-app opening signed with the phone's
  device key, records the one opening, the sender sees "Opened", and the blob is
  purged after the last reader (or by the 14-day sweep).
- The reader's page never fetches it. It keeps the seal's reference
  (`noteViewOnceRef`) and the card hands key, digest and type to the phone app
  (`openViewOnceSealed`); the app's view-once screen fetches the blob with its
  signed opening and opens it itself (`SealedFile.java`, the same AES-256-GCM
  chunked format as `@polaris/chat-crypto/file-content`), then shows it with the
  same timer, watermark, source mark and screenshot protection.
- The phone app's page is the MLS device (a WebView of the dashboard), so the
  app needs no MLS of its own: only the key handed over on the same phone.
- An app older than this shows "Update the Polaris app to open it" on the card
  instead of a button that cannot work.

## Limits

- The server cannot check that a sealed view-once file is a photo, video,
  recording or text: its type is inside the seal. The composer offers it only
  for those, and the phone screen refuses any other type.
- A blob that fails to open on the phone has already used its one opening.
- Needs a released Android build (0.1.18) to open; iOS has no view-once screen
  for either path yet.

## Seen again in production (2026-11-30)

The owner still saw "View once / Message / Opens only in the phone app / That
could not be sent". Not a regression: the fix above sat on
`fix-sealed-view-once` and never reached main, so production kept the old
refusal. It lands with `ci-e2ee-auto-combo`, together with BUG-0142 (a sealed
view-once text has an empty body, which no device could open).

The same change makes view once open in a browser and the desktop app, as
Signal Desktop does, instead of only in the phone app: the reader opens it
once, it is recorded before a byte is sent and is then gone on every device,
and the sender sees "Opened". The web viewer has no download, copy, drag or
forward, hides itself while the window is in the background, and the desktop
app keeps its window out of captures while it is open. The phone app needs no
change; it keeps its signed opening and its own protected screen.
