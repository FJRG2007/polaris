# Battery Tapo cameras: waking one without a hub

C400, C410, C420, C425 and the like sleep with only their radio up. Polaris
wakes one over the LAN when somebody opens it. No hub, no TP-Link cloud call and
no extra account: the camera's existing password (the TP-Link account one) is
still what the video stream asks for.

## What is used

| Step | Traffic | Effect on a sleeping camera |
| --- | --- | --- |
| Discovery (TDP v2) | UDP 20004, one datagram | Answered with MAC and `sleep`; stays asleep |
| Wake | TCP connection to 443, held | Wakes it; idle, it stays awake about 17 s |
| Video | TCP 8800 | Keeps it awake while the stream is open |

Code: `lib/integrations/tapo-discovery.ts`, `lib/camera-lan-wake.ts`,
`lib/camera-wake-open.ts`. Only opening the live view, testing a camera and the
add dialog wake it. Nothing on a timer does: every wake costs charge.

## Sources and how far they go

- [HomeAssistant-Tapo-Control #1503](https://github.com/JurajNyiri/HomeAssistant-Tapo-Control/issues/1503):
  packet captures on a C460 (a SYN to 443 wakes it, discovery does not), and a
  comment with five C425 answering discovery while asleep. **Not measured on a
  C410**, and Polaris has not been run against a real camera.
- [go2rtc #2201](https://github.com/AlexxIT/go2rtc/issues/2201): some firmware
  sends the main stream encrypted or as H.265, which the relay may not decode;
  the small stream works. Unrelated to waking.
- TP-Link's app wakes a camera through its own cloud. No public API and no
  open-source client doing it was found (searched pytapo,
  HomeAssistant-Tapo-Control, go2rtc), so Polaris does not call it.

## Limits

- The camera ignores connections coming from its own default gateway's address
  (#1503). A router that translates traffic between Polaris and the camera's
  network therefore prevents the wake; route between them instead.
- Only cameras this server reaches directly. One behind another server's relay
  is not woken from here.
- "No route to host" from a camera that answers neither discovery nor the wake
  means it is not on the network at that address: flat battery, out of Wi-Fi
  range, or a new IP. Once its MAC is known (from its first discovery reply),
  Polaris follows it to the new one.
