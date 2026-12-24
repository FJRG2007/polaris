# BUG-0407: A screen share in the desktop app looked like a slideshow

- Area: Calls, Desktop app
- Status: Fixed, watching
- Reported: 2026-12-16 (owner)
- Where: `dashboard/apps/web/src/app/(app)/chat/call-quality.ts`

## Seen

Screen shares between two Windows desktop apps arrived at about one frame a
second, "photos instead of video", far from what Discord does. One sharer was
behind a relay tunnel (~10 Mbps, handled by `fix/screen-share-relay-fps`); the
rest of this entry is the capture and encode side, which applies on a LAN too.

## Cause

Confirmed in code, not yet on a Windows call:

- On the top rung (30 fps or more) a share was hinted `motion` but encoded with
  `degradationPreference: "maintain-resolution"` (`screenTuning`). Held to every
  pixel of a 1440p or 4K capture, any picture that moves overshoots its allowance
  and the encoder drops nearly all frames. BUG-0161 measured 1.9 encoded fps from
  a 60 fps source this way. The starvation watch that switches a share to
  `maintain-framerate` only fires after 6 s plus two readings, and only when the
  capturer delivers 10 fps or more.

Checked and ruled out:

- Windows capturer flags. The `AllowWgcScreenCapturer` / `AllowWgcWindowCapturer`
  features no longer exist in current Chromium `media/webrtc/webrtc_features.cc`
  (only `WgcRequireBorder`, `AllowWgcUsingTexture` and `WgcWindowCroppingFallback`
  remain), so there is nothing to enable; the desktop switches are unchanged.
- The capture rate: the ladder already asks `frameRate: { ideal: 30 }` on the top
  rung, and Electron's `setDisplayMediaRequestHandler` source goes through the same
  constraints as any `getDisplayMedia`.

## Fix

The top rung's preference is now `balanced`: the encoder may give up some size as
well as frames, but only while it is actually overusing its allowance. A still page
never does, so BUG-0332 and BUG-0036 (sharp text, no 540p viewers) are not
weakened: `detail` rungs (auto has brought the share down) keep
`maintain-resolution`, and a share found starving still moves to
`maintain-framerate`. `balanced` is neither of the two behaviors those bugs were
about.

## Verified

`call-quality.test.ts` (tuning per rung). Not exercised: a real Windows call.

## If it happens again

Collect, from the sharer, the `outbound-rtp` `framesPerSecond`,
`qualityLimitationReason`, `encoderImplementation` and the `media-source` `frames`
rate. Captured fps low means the Windows capturer (window sources are the
suspects); captured high and encoded low means the encoder or the uplink.
