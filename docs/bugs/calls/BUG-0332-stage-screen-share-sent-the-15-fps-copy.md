# BUG-0332: A screen share watched on the call's stage arrives soft and choppy instead of at full quality

- Area: Chat, calls, screen share
- Status: Fixed, watching
- Reported: 2026-12-07, by the owner ("screen share/stream quality in calls is quite bad when it should be maximum quality, like Discord")
- Where: `dashboard/apps/web/src/app/(app)/chat/call-layer.ts` (`layerWant`), `dashboard/apps/web/src/app/(app)/chat/call-quality.ts` (`SCREEN_LADDER`)
- Related: [BUG-0001](BUG-0001-screen-share-low-quality-by-default.md), [BUG-0036](BUG-0036-watched-screen-share-arrives-at-540p.md), [BUG-0161](BUG-0161-shared-game-freezes.md)

## What happened

A shared screen looked soft and moved in steps for the people watching it in the
call, even on fast connections. It only looked right once somebody clicked it to
focus it or put it full screen.

## Cause (confirmed from the code of the client and of the media server)

1. **Viewers were sent the fallback copy, not the stream.** A share goes up as
   its own size plus one 720p copy at 15 fps and 1.5 Mbps (`screenLayers`,
   BUG-0161). Each tile tells the media server which copy it wants
   (`call-layer`): a focused or full-screen tile asked for the top copy, every
   other tile asked by its size in device pixels, raised to at least 720p for a
   screen. The media server answers a size with the smallest copy that is at
   least nine tenths as tall (`MediaTrackReceiver.GetQualityForDimension`,
   `layerSelectionTolerance = 0.9`, livekit-server v1.13.9 - the deployment
   runs `livekit/livekit-server:v1.13`). With copies at 720 and the source's
   height, any tile up to 800 device pixels tall got the 720p copy at
   **15 fps**. That is the stage in the call panel on any ordinary monitor, so
   the default way of watching a stream was the fallback: text scaled down to
   720p and back up, and a game at 15 frames a second.
2. **Automatic capped the source at 1080p.** The screen ladder's automatic
   ceiling was 1920 wide at 30 fps. On a 1440p or 4K monitor every share started
   out scaled down, so small text was soft before it left the sharer's machine.

Not the cause: the codec (H.264 in hardware, VP8 when encrypted, BUG-0161), the
content hint, and the degradation preference (`maintain-resolution` until the
share is seen moving), which are unchanged.

## Fix

- A screen tile on the stage now asks for the top copy whether or not it is
  focused, from a short edge of 360 device pixels up (`SCREEN_TOP_FROM_EDGE`).
  A smaller thumbnail still asks by size (720p at least), and a machine short of
  processor or a line losing the call's sound (`call-pressure`) still asks by
  size, as BUG-0161 requires.
- Automatic now opens a share at the display's own size at 30 fps (kept within
  4K's worth of pixels, BUG-0026), with an 8 Mbps ceiling. 60 fps stays a
  choice ("Highest" on the bar, or the stream settings), and the walk still
  brings a struggling machine or line down to 1080p.
- The stream settings (Gaming, Screenshare, or a resolution and frame rate)
  were already offered from the share button and the desktop share picker, and
  are kept per browser, as the quality bars are.

## Verified

- Unit tests for the tile rule and the ladder (`test/chat/call-layer.test.ts`,
  `test/chat/call-quality.test.ts`, `test/chat/stream-shape.test.ts`) and a
  type check of the dashboard.

## Not verified

- No real call was run: there is no Docker or media server on the development
  machine. Whether the stage now receives the top copy, and the sharer's
  processor cost at the source size on a 1440p or 4K monitor, have not been
  measured.

## If it happens again

Collect `chrome://webrtc-internals` from a viewer (the inbound video's
`frameWidth`, `frameHeight` and `framesPerSecond`) and from the sharer (each
outbound copy's size, `qualityLimitationReason` and whether it is active), and
the tile's size on screen.

## Related

- [BUG-0446](BUG-0446-screen-share-one-fps-over-relay.md): a relayed share at one frame a second.
