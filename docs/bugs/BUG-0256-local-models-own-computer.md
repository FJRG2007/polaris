# BUG-0256: Local models could not run on your own computer, and a stopped model server could only be waited on

- Area: Polar; Local models
- Status: Fixed, watching
- Reported: 2026-12-02 (owner)

## Seen

"No veo la opcion de mi propio ordenador." Polar settings > Local models listed
"This server" and the deployment's other servers, never the computer the owner
was sitting at, even with the Polaris desktop app paired and its runner already
able to install Ollama and pull models there (Account > Computers). On the same
screen, a model server that had stopped said "The model server on this server is
not answering ... this page tries again by itself" and offered nothing to press.

## Cause

- `screenServers()` (`lib/polar/local-models/screen.ts`) built the list from
  `listEngines()` and `listHosts()` only: servers with a deployed model server.
  The paired computers (`AgentRunner`, `lib/computers/computer-service.ts`)
  were never read, so the machine that already reported its hardware, runtime
  and models through `local-models` / `local-install` had no way onto this page.
- The "not answering" state rendered a hint with no action; nothing on the
  screen could restart the model server's service, although Deploy can.

## Changed

- A machine on the screen is either a server or `computer:<runner id>`
  (`lib/polar/local-models/targets.ts`). The reader's own paired computers with
  the `local-models` feature are listed after the servers (`agents.manage`,
  never while viewing as somebody else), with their online state. Inside the
  desktop app, its own computer is named "This computer" and picked first; an
  unpaired desktop gets a "Run models on this computer" card that pairs it in
  one press with the same code flow as Account > Computers.
- On a computer the tabs work through its runner's existing `local.install`
  frame: Models (installed models, other model servers found, remove), Discover
  (graded list plus the install catalog), Downloads (pause, resume, cancel),
  Server (install, start or remove the runtime), Presets. No desktop change: an
  app without `local-install` is shown as too old to install models, offline is
  said as offline.
- The action route takes `restart` for a server whose model server stopped
  answering (`restartEngine` in `runtime.ts`, the same service restart Deploy
  does; models and settings stay) and the "not answering" state is now an empty
  state with "Start it again" for an administrator.
- Every model of the CanIRun.ai list, and every Hugging Face quantization, is
  graded for the chosen machine with CanIRun.ai's own formulas
  (`lib/polar/local-models/canirun/`), with the runtime it runs on and the
  fastest one for that hardware (`docs/local-model-runtimes.md`).

## Verified

Unit tests for the target ids, the computer list entry, the CanIRun.ai port and
the runtime choice; the routes' permission tests; `tsc` and `next build`. The
desktop runner was not exercised from this machine: the frames sent are the
ones Account > Computers already sends.
