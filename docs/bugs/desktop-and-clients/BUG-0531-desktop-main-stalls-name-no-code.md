# BUG-0531: Polaris desktop stops answering and the log never says which code held it

- Area: Desktop app
- Status: Open (diagnosis shipped, cause not yet proven)
- Reported: 2026-12-31 (owner)
- Where: `clients/desktop/src/main/current-task.ts`, `task-labels.ts`, `hang-watch.ts`

## Seen

Reloading for an update in Polaris desktop 0.1.218 left the window "Not
responding" (`main-stuck ms=5045`, `main-back ms=28272`). The same day four more
stalls reached 30 s or longer, and `loop` lines show single delays of 1 to 2.4 s
on an idle app. BUG-0379 and BUG-0382 fixed synchronous calls found by reading
the code; the stalls came back.

## Cause

Not proven. What the log does establish:

- No `ipc-slow` line accompanies the long stalls of 2026-12-31, so they were not
  in the synchronous part of an IPC handler.
- `main-stuck` carried no name of the work in progress, so nothing else could be
  ruled in or out.

Suspected, unproven:

- The once-a-second clipboard look while the history is on (`launcher.ts`): a
  program that owns the clipboard and does not answer can hold a reader.
- Starting a program (synchronous on the main process) slowed by an antivirus.
- The 1 s delays on an idle app being how Electron drives Node's timers rather
  than any code of ours.

## Fix

Diagnosis only. `main-stuck` and `main-back` now carry `task=` (the unit holding
the thread) and `last=` (the last one of 20 ms or more); `loop` carries the
longest unit of its ten seconds (`task=`, `taskMs=`). Units are named centrally:
IPC handlers, timers, event listeners, and the blocking calls (files, program
starts, shell, credential store, clipboard), and what a started program or an
opened socket answers later (`child:reg:callback`, `child:powershell:stdout:data`,
`socket:data`).

`task=none`, or a `taskMs` far below `max`, means the time was spent outside
every named unit: code after an `await` that makes none of those calls, Electron
or Chromium themselves, garbage collection, or a callback of the app's own that
nothing names. Not named: sockets a server of ours accepts, UDP sockets, network
responses, file streams, helper (`utilityProcess`) messages, and `webRequest`,
protocol and menu handlers.

## Guard

`clients/desktop/test/main/hang-watch.test.ts` blocks the thread inside named
work and reads the name on both lines; `task-labels.test.ts` covers the labels.

## Lesson

A watchdog that only says "stuck" leads to fixes by guesswork. Record what was
running before changing code.
