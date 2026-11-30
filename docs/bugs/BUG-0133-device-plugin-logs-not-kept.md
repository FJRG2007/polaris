# BUG-0133: What a device plugin said was lost when the app closed

- Area: Desktop / device plugins
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: "most Hercules things do not work")

## Seen

Looking into the report, nothing on the computer said why a Stream 100
control did nothing: `%APPDATA%\Polaris\logs` holds `perf.log`, `startup.log`
and `links.log`, and none of them carries a plugin's warnings ("the app did not
run call.mic: timeout", "could not change the volume", "OBS Studio did not run
record: auth").

## Cause

The plugin host (`clients/desktop/src/main/plugins/electron.ts`) sent every
plugin `log` message to the console only, which a packaged app shows nobody
and which is gone once it closes.

## Changed

- `electron.ts`: each plugin line also goes to `logs/plugins.log` through the
  same rotating, rate-limited writer as `perf.log` (`PerfLog`, two files of
  1 MB, 60 lines a minute, a flood counted).
- `perf-log.ts`: `PerfLog.write` takes an optional message, JSON-quoted at the
  end of the line so a newline in it cannot forge a line, cut at 500
  characters. `perf.log` itself still carries no words.

## Test

`clients/desktop/test/main/perf-log.test.ts`: "ends the line with the message
JSON-quoted, so it can never start a line of its own".
