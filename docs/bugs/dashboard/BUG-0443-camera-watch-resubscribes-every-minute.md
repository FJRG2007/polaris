# BUG-0443: A camera set to record on movement is reported as never recording

- Area: Places
- Status: Partly fixed, watching
- Reported: 2026-12-22
- Where: dashboard/apps/places/src/lib/watcher.ts

## Seen

The owner believes "record on movement" never recorded on movement for one
camera.

## Confirmed in the code

- The camera watcher restarted a camera's ONVIF subscription whenever the row's
  `updatedAt` changed, and the availability sweep writes `lastSeenAt` every
  minute. Every watched camera was resubscribed every minute, dropping what it
  reported in between.
- Recording on movement with the camera's detection set to "none" records
  nothing, and no screen said so.

## Changed

The watch restarts only on what the subscription is made with. The camera dialog
and the timeline say when nothing detects movement.

## Not verified

The reporting camera's own settings and logs were not read, so it is not proven
that either of these is why it did not record. If it recurs: its detection
option, its ONVIF port, and whether any event is listed for it.
