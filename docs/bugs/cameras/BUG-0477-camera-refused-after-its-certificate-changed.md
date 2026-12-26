# BUG-0477: A camera refused privacy after its certificate changed

- Area: Places, cameras
- Status: Fixed, watching
- Reported: 2026-12-25 (owner)
- Where: `dashboard/apps/places/src/lib/tapo-controls.ts`,
  `dashboard/apps/places/src/lib/camera-identity.ts`

## Seen

- Turning privacy on: "1 of 1 did not switch: Indoor Studio Camera A different
  device answered at this address."
- It was the same Tapo C210: the hardware address at its IP was the recorded one.

## Cause

- The camera's self-signed certificate changed, so it no longer matched the
  fingerprint pinned on the first sign-in. Why it changed is not known; no
  public report of Tapo cameras regenerating it was found.

## Changed

- A changed certificate is taken on its own when the hardware address at the
  camera's IP is the recorded one and the camera then proves it holds the
  password (the two secure sign-ins). Written to the camera's events and the
  audit log. Anything else stays refused, with "Trust this camera".
- The oldest sign-in is never used for this: it gives the password hash to
  whoever answers.
- DIRIGERA hubs keep refusing: their token would go to the unproven device, and
  accepting it proves nothing.

Not exercised on a real camera.
