# BUG-0406: A remote person's screen share looks like still images, about one frame a second

- Area: Calls
- Status: Fixed, watching (the codec half is open)
- Reported: 2026-12-16 (owner)
- Where: `dashboard/apps/web/src/app/(app)/chat/call-quality.ts`

## Seen

A participant joining remotely through the Polaris relay shared a screen and
everybody watching saw still images, about one frame a second.

## Evidence collected on the server (21:24-21:35 UTC)

- The sharer's ICE remote is the relay's userspace WireGuard tunnel container;
  the media server's local candidate flipped between the LAN address and the
  relay's public one (74 "ice reconnected or switched pair" in 20 minutes).
- The share published as simulcast VP8: a 1280x720 copy at 1.5 Mbps and a
  2560x1440 copy at 8 Mbps. The tunnel carried about 10 Mbps each way.
- 9 PLI and 9 NACK lines in 20 minutes, no clock skew against the media path.

## Cause

Proven from the code, consistent with the evidence:

- The share opens at the source rung (BUG-0332) with `maintain-resolution` and
  the `detail` hint (BUG-0036), so a narrowed line is answered by dropping
  frames, never size. An 8 Mbps top copy over a path that carries about 10 Mbps
  both ways, with the 1.5 Mbps copy beside it, is past what the sender's
  bandwidth estimate allows, and the encoder gives up frames.
- Nothing walked it down. `troubleOf` ignores `qualityLimitationReason`
  "bandwidth" on purpose (it is the estimate still climbing at call start), a
  screen's own frame count is not read (a still page legitimately sends almost
  none), and `screenStarved` only fires from ten captured frames a second and
  answers with the motion ladder, which keeps frames and is the wrong answer
  for a line that cannot carry the size.

Hypotheses, not proven here:

- The link flapping (pair switches, PLIs) adds freezes on top: every switch
  costs the viewer a keyframe at the top copy's size.
- The viewer asking for the 1440p copy and freezing on every PLI instead of
  taking the 720p one (not examined from the viewer side).
- Why VP8 and not H.264, see below.

## Codec: VP8 although the code asks for H.264

`publishTrack` asks for `h264` (`vp8` on an encrypted call), but livekit-client
overrides it in two places: when the server's join response lists enabled
publish codecs that do not include the requested one (it takes the first listed),
and when the server's reply to the track request names another primary codec.
Either is the server's configuration or the call being end-to-end encrypted, and
neither can be seen from the client code. If the call was sealed, VP8 is by
design (no backup codec on an encrypted call). If not, the media server's codec
list is where H.264 is being removed. Left unchanged; collect the join
response's enabled codecs and the track's `codecs` in the next occurrence.

## Fix

A share auto cannot send is now read as trouble on the line. While a share is
open, the stats already read every two seconds also count whether its largest
copy encodes under a quarter of what is captured while that copy's encoder names
the bandwidth (`screenLineStarved`, from two captured frames a second, so a still
page - which reports no limitation - is never touched). Two readings in a row set
`CallHealth.stalled`; the auto walk counts it as line trouble with weight three,
so two readings (thirty seconds at the ordinary cadence, ten while settling) take
the share down one rung (source -> 1080p15 at 3 Mbps), and it climbs back after a
clean minute like any line failure. The motion check, BUG-0036 (a fast viewer's
share is not shrunk: nothing changes unless the sender's own encoder reports the
bandwidth and starves) and BUG-0332 (auto still opens at the source) are untouched.

An opening rung capped for relayed senders was not added: nothing here shows the
first 30 seconds are what failed, and the walk now comes down by itself.

## Verified

Unit tests in `dashboard/apps/web/test/chat/call-quality.test.ts` (starvation
read, still page and non-bandwidth limits left alone, two readings to a drop,
floor). Not exercised: a real call over the relay.

## If it happens again

Collect from the sharer: the share's outbound-rtp (`qualityLimitationReason`,
`framesPerSecond`, `frameWidth`, `targetBitrate`) and the media-source frames,
the rung shown in the call quality menu, the codec the track was published
with, and from the server the join response's enabled publish codecs.
