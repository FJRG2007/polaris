# BUG-0349: Minecraft: Java Edition was not picked up as a game, so the Stream 100 "Games" knob ignored it

- Area: Desktop, Stream 100 device plugin
- Status: Fixed, watching
- Reported: 2026-12-08, by the owner
- Where: `clients/desktop/src/main/game-detect.ts`

## What happened

With Minecraft open on Windows, the Hercules Stream 100 plugin's "Games" knob
did not pick it up, so its preset volume was never applied to the game. The
presence card did not show it as being played either.

## Cause

The desktop knew Minecraft only as `minecraft.windows.exe`, which is Bedrock
Edition. Java Edition runs as `javaw.exe` (or `java.exe`), and those names are
deliberately not a game on their own, so that no Java program is called
Minecraft. `matchGame` therefore never matched it, the desktop never listed it
in the games it sends, and the plugin never routed the `javaw` audio session to
the knob.

## What was changed

- For a Java program only, the Windows reader also reads its command line and
  main window title and keeps a single flag: whether they are Java Edition's
  client. The markers are the client's entry points and launch flags used by
  the vanilla launcher, Fabric/Quilt, Forge/NeoForge, MultiMC/Prism, and Lunar
  (`MINECRAFT_JAVA_MARKERS`), and the title "Minecraft 1.x", "Minecraft* 1.x"
  or "Minecraft NeoForge* 1.x" (`MINECRAFT_JAVA_TITLE`). This is how Discord's
  open-source detector (arRPC) does it: the executable plus a part of its
  arguments.
- A flagged Java program matches as "Minecraft" with the key of its own program
  (`javaw.exe`), which is what the plugin's audio routing looks the session up
  by. A Java program without the flag still matches nothing.
- Linux reads the same markers from `/proc/<pid>/cmdline`; macOS runs
  `ps -A -o args=` only when a Java program is running.
- The command line never leaves the module; only the match does.
- Desktop 0.1.194.

## Tests

- `clients/desktop/test/main/game-detect.test.ts`: launcher command lines
  match, a server and a plain jar do not, titles, the reader's flag column, the
  match key, Linux and macOS arguments, and that the C# reader embeds every
  marker and no single quote.
- The C# reader was compiled with `Add-Type` on Windows PowerShell 5.1 and run
  against a live CurseForge NeoForge 1.21.1 client: the parsed list matched
  `{ key: "javaw.exe", name: "Minecraft" }`.

## Not verified

- Not run in the desktop app or with the Stream 100 hardware; the plugin's
  audio routing was read, not exercised.
- Not run on macOS or Linux.

## If it happens again

Check the launcher's command line for a marker in `MINECRAFT_JAVA_MARKERS` and
the window title against `MINECRAFT_JAVA_TITLE`; a launcher that starts the
game with neither needs its own marker.
