# Hercules Stream 100

Polaris drives the Hercules Stream 100 itself: four endless encoders (press to
mute), four lit buttons and a 480x272 display. The implementation is
`crates/polaris-stream100`; this page is the protocol it implements, what the
official Windows driver adds, and where the work stands.

Sources: two open projects were read to learn the protocol, and the
facts below were checked against the device's own traffic where a recording
exists. No source code was copied from either.

- OpenStream100 (github.com/AnaheimTulley/OpenStream100): Linux, talks to the
  device directly over libusb. No license file, so only facts were taken.
- hercules-wave-link-bridge (github.com/Sam-D03/hercules-wave-link-bridge):
  Windows, MIT, drives the device through the Hercules SDK.

## The device

| Field | Value |
| --- | --- |
| USB id | `06f8:e053` (Guillemot / Hercules) |
| Device class | `00/00/00`, composite (`USB\COMPOSITE` in its compatible ids) |
| Interface 0 | input: interrupt IN endpoint `0x81`, 64-byte reports. Vendor-specific (class `0xFF`) per cont1nuity/hercules-stream-linux `docs/DEVICE-IO.md`, so neither Linux nor macOS binds a class driver and libusb claims it directly |
| Interface 1 | display: alternate setting 1, isochronous OUT endpoint `0x01`, 952-byte packets |
| Firmware | `HSM01_S32L4R7_v1_42` ships with Stream Control 2.05.8 |

### Input report (interface 0)

| Byte | Meaning |
| --- | --- |
| 1 | buttons. Knob presses 1-4: `0x01`, `0x02`, `0x04`, `0x08`. Lit buttons 1-4: `0x10`, `0x20`, `0x40`, `0x80` |
| 2 | bit 0: the power button (New-Hera-lunx, `docs/protocol/inputs.md`) |
| 3-10 | four signed 16-bit little-endian encoder positions, knob 1 to 4 |

Encoder positions are absolute and wrap at 16 bits; only the difference between
two reports means anything. The knobs are endless double-wiper
potentiometers with no detents; the firmware's accumulator moves 512 counts per
full turn, clockwise up (New-Hera-lunx, `docs/firmware/knobs.md`). The Hercules
SDK's encoders are the same accumulator, so the scale is the same on every
route. Polaris counts one step of "Volume per click" as 20 counts, about 26 per
turn (BUG-0064; it was 48, never measured, so a turn moved about 21%).

The knob-press bit order follows the printed numbers: measured on a real unit
on 2026-11-26 (through the Hercules SDK, whose button word is bytes 1-2 of this
report) and the order New-Hera-lunx reads from the firmware. OpenStream100's
calibration (`0x08, 0x01, 0x04, 0x02`) did not hold. It stays a setting
(`KnobMap`) for a unit that differs.

### Display messages (interface 1)

Every transfer on isochronous OUT `0x01` is one sync packet - `"HERCULES"`
and 944 zeros - followed by one `SM` message in zero-padded 952-byte packets,
at most ten packets in all. A message sent without the sync packet is never
read (this is why the first keep-alive Polaris sent kept nothing alive).

| Offset | Size | Meaning |
| --- | --- | --- |
| 0 | 2 | `"SM"` |
| 2 | 2 | message length, header included, LE |
| 4 | 2 | checksum, LE |
| 6 | 2 | sequence number, LE, one per message for the whole session |
| 8 | .. | commands, ended by `0x00` (the keep-alive has no end byte) |

Checksum: 16 bits, starting at zero, over every byte except offsets 4 and 5;
per byte `crc ^= byte`, then eight times `crc = crc & 1 ? (crc >> 1) ^ 0x8005 : crc >> 1`.
It matches every message recorded from the official software (192 in one
recording of its start-up, and the keep-alive, configuration and
acknowledgment published by New-Hera-lunx); the firmware drops a message
whose checksum is wrong before reading it.

| Command | Bytes | Meaning |
| --- | --- | --- |
| `0x00` | 1 | end of the list (alone: an idle heartbeat) |
| `0x10` | 24 | host description: `10 01`, OS version 4 x u16, SDK version, 12 zeros |
| `0x11` | `11 00` | host present; with `0x10` it is the official keep-alive, every 500 ms |
| `0x12` | `12 00 00 00 00` | screen on |
| `0x13` | `13 00 00 00 00` | screen off |
| `0x14` | 1 | acknowledges the controller's device-information message |
| `0x31` | `31 01 00 <0-100>` | backlight brightness |
| `0x33` | `33 00 00 <first> <count u16> 00` + RGB565 LE | palette |
| `0x37` | `37 01 <tile u32> 00 f0 0f` + 4080 | background tile |
| `0x38` | 16 | screen configuration: `38 <screen type> <background type> <darkest u32> <lightest u32> <action-zone style> <action-zone color u32>` (bytes 1, 2, 3-6, 7-10, 11, 12-15), colors `0x00RRGGBB` little-endian, style 0-5; background type `0xff` = the host's own image; the action-zone color is the separators' (below). Captured from the official software: `38 00 04 ffffffff ffffffff 04 ffffffff` |
| `0x35` / `0x36` | .. | the firmware's own 32x32 icons and 110x16 labels (not used) |
| `0x30`, `0x32`, `0x34`, `0x40`, `0x41` | .. | LEDs, panel and meter settings (not used) |

The image is 8-bit indexed, 480 x 272, in 32 tiles of 4080 samples. Tile
`t` holds the pixels at `(8 * column + dx, 4 * row + dy)` (60 columns, 68
rows) for its `(dx, dy)` in `display::TILE_OFFSETS`, coarse to fine; the
firmware fills a block around each sample of the early tiles, so the picture
sharpens tile by tile and the tiles must go in order. The first tile after
the screen is set up carries screen on, brightness, configuration `0xff` and
the palette ahead of it (a 4642-byte message); every other tile is a
4098-byte message. The official software sends one tile every other 20 ms
slot; Polaris sends one every 40 ms, so a whole page takes about 1.3 s.

The session: the keep-alive (`0x10` + `11 00`) every 250 ms, and a heartbeat
(`0x00` alone) in any 20 ms slot with nothing else to send - the panel goes
dark when that cadence stops. While a host is
present the controller repeats a device-information message in its input
reports (after the controls block, a lowercase `sm` message of type 1 whose
bytes sum to zero); the host answers each with `14 00`. A host that does not
is dropped after a few seconds: the Hercules logo, then a dark screen.

Polaris draws its own page (`screen::render`): one column under each knob
with what it follows, its volume as a number and a bar (red when muted, a
dash when nothing it follows is playing). The page is drawn in full color
at the panel's own 480 x 272 and put into the palette only once finished:
letters come from the outlines of the chosen font (`screenFont`: Roboto Medium,
the default, Atkinson Hyperlegible Bold, Bebas Neue or Share Tech Mono, all in
`crates/polaris-stream100/assets` under the SIL OFL 1.1) with smooth edges, not
a 5x7 bitmap blown up into blocks. The
palette is a function of the look alone (`theme`): the page's seven colors,
fourteen shades of each text color over the background, and with a picture
that picture's own colors (median cut). A redraw never resends it; a new look
sends it on the first tile and draws the page whole, since a new palette
recolours every pixel already on the panel.

What a knob changes never costs a tile. Every tile spans the whole screen and
a coarse one fills 8x4 blocks everywhere, so a redraw for a new volume turned
every label to blocks for 1.3 s (BUG-0276). Instead the knobs page reserves the
end of the palette (`theme::Theme::animated_from`): each volume bar is drawn
once as bands of rows, one slot per band, each volume figure as seven-segment
digits, one slot per segment (the percent sign beside it never changes and is
drawn from the font, smooth: BUG-0305), and each channel's level meter (`meterStyle`) as
bands beside its bar. A new volume, mute or level is one palette message
(`screen::animate`) that recolors those slots; the drawing stays on the panel.
The panel takes a palette up only with a tile, as the official software
always sends them (a palette alone left the old volume on the device,
BUG-0290), so with nothing else owed it rides the last tile
(`screen::CARRIER_TILE`, one pixel per sample, no block) sent again with the
samples the panel already holds. Nothing is drawn behind a figure: an unlit
segment takes the palette color the page is drawn in under it. Over a picture
the patch right behind each figure is the picture blurred, fading into the
sharp picture (`screen::base`), so that one color matches what is around the
segment and no ghost `188` shows (BUG-0304). A look with a picture keeps 48 slots for it and cuts the
bars coarser.

A page is redrawn only when it changes, and only the tiles that differ go out.
A page somebody caused (a knob, a button, the idle page coming or going)
supersedes the one being drawn at once. An idle page that replaces another
idle page waits for the one being drawn to finish and stay 2 s
(`screen::IDLE_HOLD`): its figures change every second and a page takes 1.3 s,
so restarting each time kept the panel in its blocky first passes for good.
Another page of knobs keeps the volumes, bars and meters the panel shows until
its names and buttons are drawn whole, then sends its own palette
(`Painter::held`, BUG-0306); the switch itself is still a progressive redraw of
the whole screen.
A brightness change alone is one `0x31` command; "Off" sends `0x13`.

The look's stored keys (flat plugin values; every one defaults to today's
page): `backgroundColor`, `textColor`, `accentColor` (`#rrggbb`), `labelSize`
(`small`, `medium`, `large`), `screenFont` (`roboto`, the default, `atkinson`,
`bebas`, `shareTech`), `backgroundImage` and `knob1Image`..`knob4Image`
(`data:image/png` or `data:image/jpeg` base64 URLs, at most 8 MB of text and
4096 px a side), `backgroundFit` (`cover`, the default, or `contain`) and
`knobImageFit` (`contain`, the default, or `cover`). Pictures are scaled once,
with a Catmull-Rom filter, to the exact size they are drawn at: the whole
screen, or a 40 px square at the top of a knob's column, whose name then moves
under its value.

The page's words follow the desktop app's language (`locale` on the plugin's
`start`, or the system's on an app older than that): Spanish for any `es-*`
tag, English for everything else. The 5x7 font has two rows above each
letter for an accent, so Á É Í Ó Ú Ñ Ü ¿ ¡ are drawn as themselves; other
accents drop to the plain letter and a character the font has no letter for
is a hollow box.

"Call" shows the Polaris call the app reports (`polaris.state`, read every
second and right after a call button): how many are in it, this computer's
microphone and sound, and up to five people with who is speaking and who is
muted. The app's call state has no camera, so the page does not show one.
"Now playing" shows the title and artist from the system's media session:
the GlobalSystemMediaTransportControls session manager on Windows, MPRIS on
the session D-Bus on Linux (a playing player before a paused one). macOS has
no such source an app may read: MediaRemote answers only Apple-entitled
processes since macOS 15.4 (ungive/mediaremote-adapter), so there the page
says so and the screen shows the knobs. With no call, or nothing playing,
both show the knobs.

`screen::Painter` decides all of it and hands over ready transfers, so every
transport (WinUSB today, libusb on Linux and macOS) sends the same bytes.

Sources: CataclysmX/New-Hera-lunx `docs/protocol/framing.md`, `commands.md`,
`usb.md`, `live-tests.md`, `docs/app/firmware-officiel.md` (read from the
firmware's dispatcher and the official SDK, checked on a device);
cont1nuity/hercules-stream-linux `docs/PROTOCOL.md`, `src/sm.py` (the sync
packet and the brightness message, byte-matched against captures). Facts
only; no code was copied.

### What is not known yet

- **The firmware's own panel layers** (icons, labels, meters) are composited
  over the background. Polaris never sends them, so nothing should be drawn
  over its page; this has not been seen on a device yet.
- **What `0x38`'s action-zone styles draw** was read from firmware 1.42
  (`HSM01_S32L4R7_v1_42.hsm` of the installed Hercules SDK; the image after
  its 0x80-byte header loads at `0x08000000`; the separator renderer is at
  `0x0800c5f0`, the row background at `0x0800ca98`; 1.38 holds the same
  separator code and corner table). Over the host's background, in the
  action-zone color:

  | Style | Draws | Rows from `y = 208` |
  | ----- | ----- | ------------------- |
  | 0 | line at `y = 208`, both screen edges, dividers at `x = 120, 240, 360`, rounded bottom border with black corners | host's background |
  | 1 | dividers only, `y = 223..256` | host's background |
  | 2 | line at `y = 208`, edges, dividers `y = 223..256`, bottom border and corners | host's background |
  | 3, 4, 5 | as 0, 1, 2 | filled black |
  | 6+ | nothing | filled black |

  So no style both keeps the background and draws nothing. Polaris sends style
  1 (`display::ACTION_ZONE_STYLE`) and as the color what its pages are drawn
  on under the three marks, averaged (`screen::separator_color`), or on the
  lock page that page's own median color under them
  (`screen::page_separator_color`), sent again with the palette when the look
  changes or the lock page comes or goes. Every frame also carries the marks
  itself (`screen::render`), so the preview in Polaris shows what the panel
  shows. Until 0.1.49 Polaris sent style 0, which framed the bottom of every
  page (BUG-0276, BUG-0393, BUG-0400). Not yet seen on a device.

### Other sources checked (2026-11-26)

Read as references only; no code was copied.

- **cont1nuity/hercules-stream-linux** (GPL-3.0-or-later; a libusb user-space
  driver for this device, `docs/DEVICE-IO.md` and `docs/PROTOCOL.md`). It
  agrees on interface 0's interrupt IN `0x81` (64-byte reports, low nibble of
  byte 1 the knob presses, high nibble the action buttons, signed 16-bit
  counters at bytes 3/5/7/9) and on interface 1 alt 1, isochronous OUT `0x01`
  in 952-byte packets, and on the `SM` framing (`"SM" | len u16 | CRC-16 |
  seq u16 | ops`, CRC reflected `0x8005`, init 0, bytes 4-5 skipped; a bad CRC
  is dropped silently). It adds what Polaris does not do yet:
  - interface 0 also has a **bulk OUT `0x02`** for host-to-device commands;
  - a logical frame is a `HERCULES` sync packet followed by the 952-byte
    payload packets;
  - the panel is woken with 32 recorded frames, and **heartbeats (op `0x00`)
    go every ~20 ms**: when they stop the panel blanks, and heartbeats alone do
    not repaint it (there is no framebuffer). Polaris follows that cadence
    (`screen::Painter`), and its first keep-alive, sent with no sync packet,
    was the reason nothing was ever drawn;
  - op `0x30` sets a channel LED, payload `[channel][state]`, 0 off, 1 on,
    2 blink;
  - an isochronous write to a surprise-removed device aborts the process on
    Linux (libusb); it checks the device is still there before every write.
  It documents no USB control transfers, so the start-up reads above
  (`0x52`, `0x02`) come from New-Hera-lunx alone.
- **Sam-D03/hercules-wave-link-bridge** (MIT): drives the Stream 100
  (`VID_06F8&PID_E053`) through the SDK installed by Hercules Stream Control
  (`C:\Program Files\Hercules\HSM Series\sdk`) and needs that software's
  driver; nothing at the USB level. The same route as Polaris' SDK input.
- **mixxxdj wiki, Hercules Linux Usermode Driver** (nealey/hdjd): the DJ
  Control controllers only; the Stream 100 is not covered.

## Windows: the Hercules driver

The "HSM Series drivers" package (`HercStreamMixDevice.inf`, service
`HercStreamMixDevice`, class `MEDIA`, a KMDF driver used through Thesycon's
`tlusbapi` user-mode library) matches `USB\VID_06F8&PID_E053` with no interface
suffix. It therefore replaces Windows' composite driver for the whole device:
while it is installed, nothing but the Hercules SDK (`hsm_api_core_x64.dll`)
can talk to the controller, and the SDK only while Stream Control is closed.

What the driver package adds beyond plain USB access:

- the firmware updater (`HSM01_S32L4R7_v1_42.hsm`);
- the display runtime: native mixer panels, meters, graphic elements,
  `HSM_SetLedStyle`, `HSM_SetAudioLevels`;
- an input callback that hands the same 64-byte report to the app.

### Using the device while that driver is installed

Polaris checks which service is bound to the device and whether
`Stream-control.exe` is running (`ownership::decide`):

| State | What Polaris does |
| --- | --- |
| Hercules driver, Stream Control running | says so, and asks to close Stream Control. It never closes it itself |
| Hercules driver, Stream Control closed | reads the knobs and buttons through the installed Hercules SDK (loaded from its install folder, never redistributed). If that fails, it says so and offers no driver change |
| Windows' own drivers or WinUSB | opens the device directly |
| anything else | names the driver and does nothing |

### "Use Polaris instead of the Hercules driver"

What each route really takes:

1. **Remove the Hercules driver from the device only.** Windows then binds its
   own composite driver, and interface 0 (HID) gets Windows' own HID driver.
   The knobs and buttons work with no driver installed and no certificate
   added. The display is left without a driver, because interface 1 is
   vendor-specific. The Hercules package stays in the driver store, so the way
   back is reinstalling it onto the device, or reinstalling Stream Control.
   **This is the safe option and the one Polaris offers.**
2. **WinUSB on the display interface through a signed INF.** An INF that only
   references Windows' inbox `winusb.inf` still needs a signed catalog.
   Signing it for real means Microsoft attestation signing through Partner
   Center, which needs an EV code-signing certificate. Feasible, not free, and
   not set up today.
3. **WinUSB through MS OS descriptors.** Windows binds WinUSB automatically
   when the device asks for it in its firmware. On this machine the device's
   `usbflags` key holds no `osvc` value, so there is no evidence the firmware
   does. It has to be checked once the Hercules driver is off the device.
4. **Zadig / libwdi style, done by Polaris.** Approved by the owner on
   2026-11-26 and the route Polaris offers now (next section).

### Polaris' WinUSB driver

On Windows the driver is a requirement of the plugin, not a setting. The
manifest lists it under `requires` for `win32-x64` only ("Install a driver for
the Stream 100"), so the install and update consent shows it as one more line
beside the permissions, and installing is the consent. The desktop app
(`plugins/requirements.ts`, with the driver adapter `driverRequirement` in
`plugins/official.ts`) then runs the setup below; the single Windows prompt
comes during the install. After that:

- **An install from before 0.1.11** (the old "Polaris driver on this PC"
  toggle, now gone and its stored value ignored): one that had the driver keeps
  it and is looked after as below; one that never turned it on keeps working
  through the Hercules software, and its page offers "Install a driver for the
  Stream 100" until it is done. Nothing is installed without that click.
- **Another driver takes the controller back** (a Hercules reinstall, Windows
  Update): the app puts Polaris' driver back by itself on start or when the
  controller is plugged in (one prompt) and says so in a notice.
- **The prompt is declined or the setup fails:** the page says the driver is
  not set up and that the Stream 100 works only through the Hercules software,
  if installed, and offers the same action once, drawn by the dashboard next to
  Uninstall (a host action, `InstalledPlugin.actions`). The app does not ask
  again by itself until it is clicked.
- **Uninstalling the plugin** puts the previous driver back (below).

Windows on Arm lists the same driver (the INF has an `NTarm64` section). Linux
has no driver step but lists the udev rule instead (`udevRule`, below), set up
the same way with one polkit prompt; macOS lists recording system audio
(`audioCapture`), which per-app volume needs: one system prompt, asked by the
app itself; a no is offered again on the page and opens System Settings.
The plugin's own view (`any/view/`, above the screen preview) is text only: it
asks `driver.look` and says where the driver stands and why its last setup did
not go through. One Windows
administrator prompt later the device is on WinUSB and Polaris reads it with
no Hercules software at all: no Stream Control, no `hsm_api_core` DLL, no
`HercStreamMixDevice` driver. The approach is libwdi's (studied as a reference
only, it is LGPL), reimplemented with Windows' own tools in
`clients/desktop/src/main/plugins/hercules-driver.ts`:

| Step | How |
| --- | --- |
| INF | rendered by `renderInf`: Microsoft's WinUSB template, `Include = winusb.inf` / `Needs = WINUSB.NT`, the whole device (`USB\VID_06F8&PID_E053`, no `MI_` suffix), `DeviceInterfaceGUIDs` = `{24a30efc-7c61-4f1a-baaa-f87f84a38ce1}` (`session::DEVICE_INTERFACE_GUID`; a desktop test keeps the two equal) |
| Where | `%ProgramData%\Polaris\stream100-driver`, re-owned by Administrators with SYSTEM/Administrators full and Users read only, reparse points removed first; a fresh `package-<guid>` folder per run |
| Certificate | `New-SelfSignedCertificate -Type CodeSigningCert` (code-signing EKU only, `ca=false`, RSA 3072, non-exportable key), subject `CN=Polaris Stream 100 driver (this PC only), O=Polaris`, public part added to LocalMachine `Root` and `TrustedPublisher` |
| Catalog | `New-FileCatalog -CatalogVersion 2.0`, signed with `Set-AuthenticodeSignature` (SHA-256), then the private key is deleted (`-DeleteKey`, in a `finally`), so nothing else can ever be signed with it |
| Binding | `UpdateDriverForPlugAndPlayDevicesW` with `INSTALLFLAG_FORCE` (Hercules' package is Microsoft-signed and would outrank ours otherwise) |
| Record | `state.json` beside it: our published `oemNN.inf`, the INF the device had before, the certificate's thumbprint |
| Uninstall | removing the plugin runs the elevated script's `remove` first: `pnputil /delete-driver <ours> /uninstall /force`, our certificates out of `My`/`Root`/`TrustedPublisher`, the previous INF put back on the device (Hercules' package stays in the driver store, so it simply returns), `pnputil /scan-devices`. A declined prompt keeps the plugin installed |

The elevated side takes nothing from the unelevated one but the action: the
INF is inside the script, every path comes from `%ProgramData%` and
`%SystemRoot%`. The desktop writes the script, and the elevated PowerShell
(started through `runElevated`: an argument array, never a shell command line
built from input) reads it once, checks its SHA-256 against the value baked
into its own command, and runs those same bytes. Exit codes: 0 done, 1223
declined, 10 certificate, 11 signing, 13 binding, 14 unplugged, 20 removing,
87 integrity; each has its own sentence on the page.

The plugin then reads the controller through `native::winusb`
(`crate::session`): interface 1 to alternate setting 1, the vendor reads `0x52`
and `0x02`, reports from `0x81`, and an `SM` keep-alive on the isochronous
endpoint `0x01` every 250 ms (`WinUsb_WriteIsochPipeAsap`; `nusb` 0.2 has no
isochronous transfers). Request `0xF2` (reboot to the firmware updater) and
flash writes can never be built. The Hercules SDK route stays as the fallback
for a PC that keeps Hercules' driver.

Not exercised yet: none of this has run on a real PC; no driver or certificate
was installed from the development machine. The owner's test steps are the
first run.

## Status

| Part | State |
| --- | --- |
| Input report decoding, knob engine, display message framing and checksum, image conversion, audio categories, ownership, manifest, settings (read field by field: one bad value resets only itself) | done, unit-tested (`cargo test -p polaris-stream100`) |
| Input on Windows (feature `native`) | the HID API: the largest input collection of `06f8:e053`, opened read-only and shared, one overlapped read at a time with a timeout. Windows puts the report id first (`0` when the device numbers none) and `report::from_hid_read` brings it back to the USB transfer's bytes. Exercised against another HID device (opens, times out, cancels cleanly); never against the Stream 100, which the Hercules driver holds |
| Session on Linux and macOS | `session::Session`, the same driver the WinUSB route runs (start-up reads, keep-alive, reports), over libusb (`native::libusb`, libusb 1.0 built from its vendored source into the module: nothing to install). Each system supplies only a `session::Link`. Built by CI; never run on a real unit on either system |
| Linux access | the `uaccess` udev rule `/etc/udev/rules.d/70-polaris-stream100.rules` (sorted before `73-seat-late.rules`, where udev turns the tag into the seat user's ACL), declared in the manifest's `requires` for linux-x64 and linux-arm64 like the Windows driver: listed in the install consent, written with one polkit prompt (`pkexec`) right after the install, put back by itself when it goes missing, and offered on the plugin's page when it was never consented to or the prompt was declined (`clients/desktop/src/main/plugins/hercules-udev.ts`). Without it the plugin says the system does not let Polaris open the controller |
| macOS access | nothing to set up for the controller: no driver claims the vendor interfaces. Per-app volume needs "record system audio" allowed once (`requires`: `audioCapture`) |
| Display transport | written (`screen::Painter`, `display`): sync packet, keep-alive, 20 ms heartbeat, acknowledgment, screen setup and the 32 interlaced tiles, tested against recorded messages (`tests/screen.rs`). Sent by `session::Session` over every link: WinUSB on Windows, libusb on Linux and macOS (multi-packet isochronous transfers, up to 10 packets). Not yet seen on a device |
| Per-app audio backends | Windows Core Audio and PulseAudio/PipeWire (PipeWire through `pipewire-pulse`) done. macOS 14.2+: Core Audio process taps (`native::macos`), the approach of Apple's "Capturing system audio with Core Audio taps" and insidegui/AudioCap: an app moved off 100% gets a private `CATapDescription` tap with `CATapMutedWhenTapped` and a private aggregate device on the default output whose IO proc plays it back at the knob's gain (cubic, like PulseAudio); back at 100% the tap is removed. Apps are Core Audio process objects named by their outermost `.app` bundle, so the Windows/Linux categories apply. Needs the person to allow recording system audio: the desktop app declares `NSAudioCaptureUsageDescription` and asks (manifest `requires` key `audioCapture`, `clients/desktop/src/main/plugins/mac-audio-capture.ts`; a no is offered again on the page and opens System Settings). Without it nothing is tapped and the header says so (`perAppNotAllowed`). Before 14.2 the tap API is absent (looked up at run time), the whole output keeps working and the header says per-app volume needs macOS 14.2 (`perAppNeedsMacos`). Built by CI for both macOS targets; never run on a Mac |
| Desktop binding (`crates/polaris-stream100-node`) | `Controller` (reports in, volume out, actions back) and `Reader` (reads on a worker thread, `await reader.next(500)`) |
| Device plugin (`clients/device-plugins/hercules-stream100`) | manifest generated from the crate (`cargo run -p polaris-stream100 --example manifest`, a test keeps them equal), entry `any/main.cjs`, native module built per platform by `.github/workflows/device-plugins.yml` (Windows, Linux and macOS, x64 and arm64; Windows arm64 and macOS x64 cross-compiled). Settings live only on the plugin's page, never in the app's own settings |
| Knob press | `press1`-`press4` (`Settings::knob_press`): an action id runs like a lit button's (a call action, `custom:<id>` or `launcher:<entry>`, docs/device-plugins.md "Custom actions"); empty keeps mute/unmute of what the knob follows |
| Idle screen | `idleAfter` seconds (0, the default, is never) with no report that differs from the one before: the plugin hands `Controller.setIdle` the clock and CPU (from `os.cpus()` times), memory, the system disk (`statfs`, every 30 s) and on Linux the network (`/proc/net/dev`), read every second only while it shows; the first touch, or a changed setting, brings the chosen page back. Windows and macOS have no network row: there is no reading that light from Node there (Windows' `GetIfTable2` would need new native code). The graphics card's load is not shown: no cheap reading exists. Not seen on a device |
| Game category | the engine takes running games (`Controller.setGames`), but the plugin protocol has no method that hands them over yet, so Games follows only the apps the classifier knows |

### Needed from a real device

Nothing here has touched the controller. A first test needs, on a machine with
the Stream 100 plugged in:

1. A configuration descriptor dump, to confirm interface 0 is HID and read
   interface 1's endpoints. On Linux, `lsusb -v -d 06f8:e053` is enough; on
   Windows it needs the Hercules driver off the device (route 1).
2. Permission to remove the Hercules driver from the device (route 1) and to
   put it back afterwards, to confirm the knobs work with Windows' own drivers
   and to check for MS OS descriptors.
3. Turning each knob and pressing each button once while reports are logged,
   to settle the knob-press bit order.

## The official software

What Hercules installs on Windows (read from an installed Stream Control
2.05.8, nothing changed):

| Part | Where |
| --- | --- |
| App | "Hercules Stream Control", publisher `Hercules`, uninstall key `{4E736157-448C-4D22-BF3F-1C58BE6E9B9E}`, `Stream-control.exe` (Qt 6) |
| Drivers | "HSM Series drivers", publisher `Hercules`, uninstall key `{B59074DF-80BE-4F30-AE11-6AB0B93EDE56}`, `oem*.inf` from `HercStreamMixDevice.inf`, provider Guillemot Corporation, 1.2.2.0 |
| Uninstallers | InstallShield: `"<Program Files (x86)>\InstallShield Installation Information\<key>\setup.exe" -runfromtemp -l0x0409 -removeonly` (drivers add `-remove`) |
| Start with Windows | `HKLM\Software\Microsoft\Windows\CurrentVersion\Run`, value `Hercules-Stream-Control`, unquoted path, `-minimized`. Removing it needs administrator rights |
| Service | `hercHsmInstall` (driver installer helper), start mode Disabled |
| Settings | `%APPDATA%\Hercules\Stream Control\Stream Control.ini` (QSettings), icons beside it |
| macOS | none: Hercules ships the Stream 100 software for Windows only |

**The Stream 100 has no sound card.** It registers no audio endpoint and no
kernel-streaming audio interface; the driver's `MEDIA` class is only the class
its INF chose. Every sound on the machine goes through other devices, so
removing the Hercules driver cannot take sound away. What it takes away is
Stream Control itself, the display runtime and the firmware updater.

The settings file is a QSettings ini. Each control is a `@Variant(...)`
QVariantMap streamed with `QDataStream::Qt_4_0` (type id then value, no null
flag), under `[Device_SN_<serial>]`, `pages\page_<n>\pageContent\<1-4>\`
`knobDescriptor`/`knobCustomization`/`buttonDescriptor`/`buttonCustomization`.
A descriptor's `nameHierarchy` is Stream Control's own menu path (`Apps >
Multi-app volume`, `Discord > Mute`, `Actions > Next page`); a knob's
customization holds its preset `name` and the app `sources` it follows. The
same file holds the person's Discord, Spotify and OBS tokens: Polaris reads only
the `pages\...` keys and never parses or keeps the rest.
`clients/desktop/src/main/plugins/hercules-official.ts` holds the detection, the
uninstaller check and the importer; each is pure and tested on fixtures.

### Carrying out the choice

`clients/desktop/src/main/plugins/hercules-official-run.ts` (tested with a fake machine)
does what the person picked, and `official.ts` answers the page through
`window.polarisDesktop.plugins.official(id, request)` (`look`, `choose`,
`restore`, `launch`; Windows and `hercules-stream100` only, null otherwise;
`parse`, below, on every system):

- Before any step it keeps a copy in `<userData>/plugins/official/<id>/official-software.json`:
  the Run values it may remove and `Stream Control.ini` with every
  `token`/`secret`/`password` line taken out. The first copy is kept across
  later choices; uninstalling the plugin does not delete it.
- Stream Control is asked to close (`taskkill /im`), and forced (`/f`) only if
  it is still running 5 seconds later.
- A Run value is removed with `reg.exe delete`; the HKLM one goes through
  Windows' administrator prompt (PowerShell `Start-Process -Verb RunAs`, the
  arguments in its environment). A declined prompt stops the choice there.
- An uninstaller runs only after `Get-AuthenticodeSignature` says `Valid` with
  a `CN=`/`O=` of Guillemot, the path passed in the environment, never in the
  command.
- Restore re-adds the Run values whose program still exists, writes the copy
  back with today's sign-in lines put back in their sections, and starts
  Stream Control. An uninstall cannot be undone from here: only the settings
  go back.
- `system.launchOfficial` (plugin protocol) starts only the `Stream-control.exe`
  a Run value or the copy names. It has no permission of its own on purpose:
  a new permission in the manifest would make every older app refuse the
  whole signed catalog.

### Pages, programs and Discord

The plugin's settings are flat keys the page draws itself, and the controller
has pages of them, as Stream Deck's and Loupedeck's pages are one set of
controls swapped as a whole:

- The knobs, presses, buttons and `programs` are marked `paged` in the
  manifest. Page 1 is the plain key (`knobN`, `pressN`, `buttonN`), so an
  install from before pages keeps one page and its settings unchanged. Page N
  is `key@N`, `@pages` holds how many there are (1 to 10, core's
  `PLUGIN_PAGE_MAX`) and `@name@N` a page's own name (40 characters at most).
  On a later page a missing knob follows page 1's, and a missing button or
  press holds nothing. A knob's typed name (`knobNName`) shows on every page.
- The old fixed second page (`page2KnobN`, `page2PressN`, `page2ButtonN`,
  `page2Programs`) is read as page 2 (`formerly` in the manifest, carried by
  core's `readPluginSettingValues`), so a config written before pages keeps
  working as it was.
- The plugin's page shows one tab per page and adds, renames, moves,
  duplicates and deletes them (`page-add`, `page-rename`, `page-move`,
  `page-duplicate`, `page-delete`, answered by the desktop app, which renumbers
  the keys of the pages after the one moved or deleted). A desktop from before
  pages answers that the app needs an update. An exported file carries its
  pages, and importing it adds the missing ones before applying the values.
- `device:page.next` and `device:page.previous` turn to the next and the page
  before, round from the last to the first; `device:page.goto.N` (1 to 10)
  turns to page N when it exists, and `device:page` is the next one. The screen
  marks the page and names its buttons; the page's drawing of the device
  follows it (`slots` in `latestScreenJson`).
- A knob set to `apps` follows the programs listed for it on that page's line,
  `programs` (`2: Brave Browser, Spotify; 4: VLC`). A name
  matches a program by its executable or the volume mixer's name: the same
  letters, one starting with the other (four letters or more), or the name's
  first word of five letters or more that is not a vendor's (`audio::app_matches`),
  so `Brave Browser` is `brave.exe` and `Unreal Engine` is `UnrealEditor.exe`.
- `device:media.playPause`, `.next`, `.previous` ask the system's media
  session (Windows' media transport controls, MPRIS on Linux; macOS has no
  public way).
- `device:discord.mute` and `device:discord.deafen` press Ctrl+Shift+F13 and
  Ctrl+Shift+F14 (`SendInput`, Windows only). Discord's voice state is reachable
  only through its RPC, which needs an app Discord approves, so instead the
  person records the keys once in Discord: Settings > Keybinds > Add a keybind,
  Toggle Mute (then Toggle Deafen), record, press the Stream 100 button. The
  plugin's page says so whenever a Discord button is set. Polaris does not know
  Discord's state, so the button has no on/off label.

### Audio managers with virtual devices

SteelSeries Sonar, VoiceMeeter, Elgato Wave Link and Nahimic add virtual output
devices and route each app to one of them, so one app can hold sessions on
several channels and the manager's own processes hold sessions on all of them.

- **Audio infrastructure is not an app.** `SteelSeries*` (Sonar, GG client),
  `audiodg`, `voicemeeter*`, `nahimic*`, Wave Link and Stream Control are never
  moved by any knob and are not offered in the program lists
  (`audio::is_infrastructure`). Moving them would turn a mixer channel itself.
- **Every session of a program is one program**, on any channel and whether or
  not it is playing: a Slack huddle's session exists, idle, before the sound
  starts, and a knob set to Slack (or to Calls) already holds it. When a
  process cannot be opened (packaged or elevated apps) the name comes from the
  session identifier's executable path.
- **A Polaris call takes the Calls knob only while it plays.** Polaris keeps an
  idle session open all the time; counting it made the Calls knob move Polaris
  alone and never Slack or Discord.
- **The Output knob moves what is heard.** Sonar makes its Gaming channel the
  Windows default ([SteelSeries support](https://support.steelseries.com/hc/en-us/articles/16956226107661-Why-does-Sonar-take-control-of-my-windows-audio-automatically)),
  so the default device alone is one channel. When the default is a channel of a
  virtual driver, the knob moves every output channel of that same driver
  together (the Microphone channel excepted), shows the loudest, and its meter
  is the loudest channel's (`audio::output_group`). A physical default is moved
  alone, as before.
- **Not exercised on a real Sonar install**: the grouping is unit-tested on the
  endpoint names Windows reported on a Sonar machine; the knob itself has not
  been turned against Sonar's live mixer.

### Export, import and Stream Control's settings

The plugin's page has Export and Import (`plugin-settings-transfer.tsx`,
`lib/device-plugin-settings-file.ts`). Export writes a Polaris profile file
(`polaris-device-profile` version 1, the profiles' own format, so either Import
reads it): every grouped setting, pictures included up to the file's 16 MB
(the largest left out past it, and said), never a `secret` text setting.
Import takes that file, checked against the schema and this plugin, or
Stream Control's ini. The page knows Stream Control only from the manifest's
`importSource` (its name, `.ini`, and `%APPDATA%\Hercules\Stream
Control\Stream Control.ini`, said to the reader): anything that is not a
Polaris file goes to the desktop app (`official` request `parse`, any
system), which tells whether it is Stream Control's and reads only
`pages\...` keys, keeping nothing. Either shows what would change, setting by
setting, with what Stream Control had that does not carry over (no
equivalent, a page past the second, `keptPages` in the answer); nothing
changes until Import is pressed, and Undo puts back exactly what was there.
An "Import from Hercules Stream Control" button appears when its settings
file is on this computer; otherwise the page says where the file lies. `importStreamControl` turns the first two pages into the plugin's keys
(`layoutValues`), every control of both, knob presses back to muting.

### Feature parity with Stream Control 2.05

| Stream Control | Polaris plugin today |
| --- | --- |
| Pages of 4 knobs + 4 buttons, Next/Previous page buttons | two pages, imported and driven (knobs, buttons, presses); pages past the second are listed as not carried over |
| Profiles (`profiles`, `LastProfileKey`) | in the settings model (`Settings.profiles`); not imported: the only real file read has `profiles=@Invalid()` |
| Knob: multi-app volume with a chosen app list | have as categories (calls, music, games, browser, system, other) and as a hand-picked list (`apps`, matched by executable or mixer name) |
| Knob: one app, output device, microphone | output: have; one app and microphone: in the settings model (`PageKnob::Program`, `Microphone`), not yet driven or imported (descriptor names not seen yet) |
| Knob press: mute | have |
| Button: Discord mute / deafen (Discord RPC) | have, through Discord's own keybinds (Ctrl+Shift+F13/F14, recorded once in Discord), Windows only |
| Button: media play/pause, next, previous | have (the system's media session) |
| Buttons: OBS / Streamlabs scenes, Voicemeeter, soundboard, hotkeys | missing |
| Button toggled / untoggled labels | in the settings model (`PageButton.toggled_label`); not imported (its key not seen yet) |
| Knob and button colors, LED brightness | missing |
| Display: mixer, meters, icons, background image | the mixer page (each knob's name, volume, mute) drawn by Polaris as the background, with its own driver; the firmware's meters and icons are not used |
| Broadcast / creator mode | missing |
| Firmware update | not Polaris's |

### The driver interface

hercules-wave-link-bridge reads the knobs through the Hercules driver itself,
with the official app closed and the driver left in place: it opens the device
interface `{abee8c27-397b-409d-b6dc-6161ca409d8d}`, sends `DeviceIoControl`
`0x001E200C`, `0x001E2008`, `0x001E2010` (4-byte answers), `0x001E2024` and
`0x001E2034` (4 zero bytes in), then polls `0x001E2000` for a 64-byte input
packet every few milliseconds. The display goes through `hsm_api_core_x64.dll`
from `<Program Files>\Hercules\HSM Series\sdk`.

### Input through the Hercules SDK

What Polaris does (`crates/polaris-stream100/src/native/sdk.rs`, layouts in
`src/sdk.rs`), only when Windows has no HID collection for the device and
Stream Control is not running:

1. Loads `tlusbapi_x64.dll`, then `hsm_api_core_x64.dll`, by full path from
   `<Program Files>\Hercules\HSM Series\sdk`, each only after its
   Authenticode signature is valid and signed by Guillemot (the file is held
   open against writes from the check to the load).
2. Binds eight exports: `HSM_Get_SDK_Version`, `HSM_Init`, `HSM_Exit`,
   `HSM_IsDeviceChanged`, `HSM_GetDeviceCount`, `HSM_GetDeviceInfo` (a 0x640
   structure whose first field is its size; VID at 0x20C, PID at 0x20E),
   `HSM_OpenDevice(index, int* handle, callback, user)`, `HSM_CloseDevice`.
   Nothing that sets the screen, the LEDs or the firmware.
3. `HSM_Init`, then polls `HSM_IsDeviceChanged` and the count every 100 ms for
   up to 3 s, opens the Stream 100's index, and lets the SDK's own thread keep
   the session alive (its 500 ms keep-alive).
4. The callback `int cb(int handle, const HSM_INPUT*, void* user)` hands over a
   0x60-byte state: `+0x00` u32 time, `+0x04` u32 buttons, `+0x0C` four i16
   encoders, `+0x1C`/`+0x3C` VU floats, `+0x5C` screen state. Button bits:
   knob presses 1-4 are 0x01/0x02/0x04/0x08, lit buttons 1-4 0x10/0x20/0x40/0x80,
   power 0x100. Each is moved to the HID layout's bit, so both routes share one
   decoder, its 16-bit wrap and the press-jitter filter.
5. The SDK calls back only on a change, so the first state is preceded by a
   baseline with nothing held.

Measured on a real unit (firmware 1.40, SDK 0x153) on 2026-11-26 with a
standalone probe that makes the same calls; the callbacks are kept verbatim in
`crates/polaris-stream100/tests/fixtures/sdk-states.txt` and replayed by
`tests/sdk_states.rs`:

- Callbacks arrive on the SDK's own thread on every change; the calling thread
  needs no message loop (1350 callbacks, 0 window messages).
- Every knob counts up clockwise on its own encoder (`+0x0C` + 2 x knob). A
  slow turn is one count per callback; a fast one up to 8 (once 21) per callback,
  about every 16 ms. The encoders start at arbitrary absolute values (e.g.
  -4992), so only the 16-bit-wrapped delta from the first state counts.
- The button bits above, each control pressed alone in order. Power is one
  click that sets and clears 0x100; the screen-state byte went 0xBC -> 0xD0.
- A knob press nudged knob 1 by 1 count twice as the finger landed, 1 while
  held, and 3 then 2 in the two callbacks after the release; knobs 2-4 did
  not move. The filter drops the held and release nudges; the two before the
  switch closes are far below one volume step and dropped as a partial step.
- The log has no turn marker, so it does not measure counts per turn; the
  512 per turn above comes from the firmware, and the SDK copies the report's
  accumulator, so both routes count alike.

The Polaris plugin itself has not been run against the device; only the probe
has.
