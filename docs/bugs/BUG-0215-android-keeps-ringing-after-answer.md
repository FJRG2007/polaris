# BUG-0215: The Android phone kept ringing after the call was answered or declined

- Area: Calls (Android app, server)
- Status: Fixed, watching
- Reported: 2026-12-01 (owner: if I answer or hang up, the Android app keeps ringing until I pull the notifications down)

## Seen

After a call was answered or declined - in the app or on another device - the
phone went on ringing until the notification was swiped away.

## Cause

The phone stops ringing only when its notices connection
(`/api/mobile/notices`) sends `call-ended`. Two paths never sent it:

1. Answered. Joining a call is announced as the call `moved`, with the person
   who joined as the actor (`dashboard/apps/web/src/lib/chat/meetings.ts`,
   `join` and `startOrJoin`). The route drops every change its own person made
   before it looks at calls
   (`dashboard/apps/web/src/app/api/mobile/notices/route.ts:202`,
   `change.actorId === actor.id`), so answering on the computer - or in the
   app's own page, which is how a call is answered once the app is opened -
   never reached the ringing notification.
2. A connection that reconnected. A decline elsewhere (`call-settled`) was
   matched against the calls this one connection had rung (`rang`,
   `route.ts:196`). A phone's connection drops and reopens on every network
   change, so a ring delivered on the old connection was never matched, and an
   end sent while it was reconnecting was lost outright.

The ringtone and vibration belong to the notification (`FLAG_INSISTENT` on the
ring channel), so they lasted exactly as long as the notification did.

## Changed

- `route.ts`: a call change by this person that is not a ring (answered, or
  left, on any device) sends `call-ended`. A `call-settled` ends the ring even
  when this connection did not ring it, reading the call's conversation from
  the database and only for a conversation the person is in. On every
  (re)connect, calls declined in the last 90 s (`declinedCalls`) and the call
  the person is sitting in (`callElsewhere`) are ended. Every `call-ended`
  now carries `meetingId` (additive; older apps read the tag).
- Android `IncomingCall`: the ring notification carries its `meetingId`;
  `stopCall` ends the ring for a call by its id whatever tag it rang under.
  `NoticeService` ends by tag and by id. Cancelling the notification stops the
  ringtone, the vibration and the answer screen together; nothing else holds
  the speaker or audio focus.
- Decline, answer, the caller hanging up and the 60 s timeout already ended
  the ring and are unchanged.

## Verified

- `dashboard/apps/web/test/mobile/notices.test.ts`: answered on another device
  or in the page ends the ring; a decline for a call this connection never
  rang ends it, one for a conversation the person is not in does not; a
  reconnect ends calls declined or answered meanwhile; a call the person
  starts never rings their phone. Run in CI.

## Not verified

Not run on a real phone. Check: call the phone, answer on the computer - the
phone stops at once; call again, open Polaris from the launcher and answer in
the page - the notification goes; call again with mobile data toggled off and
on while ringing, decline on the computer - the phone stops within seconds.

## Sources

- Telegram `VoIPService.stopRinging()` (stops the ringtone and
  `vibrator.cancel()`) is called from each path that ends or answers a call,
  and the service releases audio focus when the call goes,
  github.com/DrKLO/Telegram
- Android, call-style notifications:
  https://developer.android.com/develop/ui/views/notifications/call-style

## If it happens again

The server logs `mobile notices: <account> <app version> connected` and
`disconnected after Ns`: check that the phone was connected when the call was
answered, and its app version (0.1.19 or later handles `meetingId`).
