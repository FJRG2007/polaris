# Runner protocol

A runner is the small daemon on somebody's own computer that lets Polar Code
drive the coding tools installed there (Claude Code, Codex, opencode and the
rest) from any device. It dials out to Polaris over one WebSocket and never
listens on a port.

The source of truth is `dashboard/packages/core/src/runner-protocol.ts`: every
frame below is a Zod schema there, and both ends validate with it. This page is
the prose version.

## Pairing

1. Nobody presses anything. Polaris open in the desktop app, signed in to an
   account that may start agent sessions, opens an 8-character code for that
   account and hands it straight to the app's runner (`bridge.pair`). It works
   once, for 10 minutes; opening another replaces it. The page also sends the
   random key the app's window keeps for this Polaris, carried on the code, so
   a computer pairing itself again gets a new credential on its own row
   instead of a second computer, and one its owner turned off is refused.
2. The runner posts it:

   ```http
   POST /api/computers/pair
   Content-Type: application/json

   { "code": "ABCD-2345", "name": "Work laptop" }
   ```

   `name` is 1 to 60 characters (the machine's hostname is a good default).
   Separators and case in `code` are ignored. The route is rate limited to 10
   attempts per address per 10 minutes.
3. The answer, exactly once:

   ```json
   { "runnerId": "<uuid>", "token": "plr_run_...", "socketPath": "/api/deploy/ws/runner", "protocol": 1 }
   ```

   Errors: `400 {"error":"invalid_request"}`, `400 {"error":"invalid_code"}`
   (wrong, spent, expired, or the account is at its 20-computer limit),
   `429 {"error":"rate_limited"}` with `Retry-After`.

The token is stored server-side only as a hash. The person manages their
computers from **Your computers** in Polar Code's place picker: turning one off
refuses its token and closes the socket with `4005` until it is turned back on;
forgetting it deletes it and closes the socket the same way (it pairs itself
again the next time the desktop app opens there).

## Connecting

Open a WebSocket to `wss://<polaris host><socketPath>` with
`Authorization: Bearer <token>`. The path sits under the prefix the edge
already forwards to the WebSocket sidecar, so no new route is needed.

Every frame is a JSON **text** frame carrying `v` (the protocol version it was
written for, currently `1`) and `type`. A binary frame closes the connection.
The runner must send `hello` within 10 seconds; the server answers `welcome`.

## Limits

| Limit | Value |
| --- | --- |
| Frame size, either way | 1 MiB |
| Prompt | 100,000 characters |
| Hook payload | 256 KiB serialized |
| Terminal chunk | 64 KiB before base64 |
| Heartbeat interval | 20 s |
| Silence before the server drops the socket | 60 s |
| `hello` deadline | 10 s |
| Rate | 200 frames/s, bursting to 400 |
| Unsent bytes held per runner before terminal input is refused | 4 MiB |
| Sessions per runner | 32 |

## Close codes

| Code | Meaning | Runner should |
| --- | --- | --- |
| 4001 | Credential missing, wrong or revoked | Stop; pair again |
| 4002 | Protocol mismatch, or no `hello` first | Update |
| 4003 | Replaced by a newer connection of the same runner | Not reconnect from this process |
| 4004 | Heartbeat timeout | Reconnect |
| 4005 | Removed from the account | Forget the credential |
| 4008 | Rate limited | Reconnect after a pause |
| 4009 | Frame too large | Fix the sender |

## Runner -> server

| `type` | Fields | Notes |
| --- | --- | --- |
| `hello` | `runnerVersion`, `protocol: {min, max}` | First frame. Refused unless the range includes the server's version. |
| `capabilities` | `os: {platform, release, arch}`, `hostname`, `shells[]`, `clis[] {id, version, path?, signedIn: yes/no/unknown}`, `maxSessions` | Shown on Your computers. `unknown` sign-in is never an error. |
| `heartbeat` | `sessions[]` | Every 20 s; answered `heartbeat.ack`. |
| `session.started` | `sessionId`, `workdir`, `branch?` | |
| `session.ended` | `sessionId`, `reason: exited/stopped/failed`, `exitCode?`, `detail?` | |
| `hook` | `sessionId`, `seq?`, `payload` | A vendor hook payload as the CLI handed it. Same handling as the HTTP hook route. |
| `event` | `sessionId`, `kind`, `detail` | For a CLI without hooks, in Polaris's normalized vocabulary. |
| `permission.request` | `requestId`, `sessionId`, `payload` | Waits on a person (up to about two minutes); answered with `permission.decision`. |
| `terminal.output` | `sessionId`, `seq`, `data` (base64) | Never stored; fanned out to viewers. |
| `error` | `code`, `message`, `sessionId?` | |

A frame about a session only counts for a session placed on that runner;
anything else is answered `error` `unknown_session`.

## Server -> runner

| `type` | Fields |
| --- | --- |
| `welcome` | `runnerId`, `protocol`, `limits` |
| `heartbeat.ack` | |
| `session.start` | `sessionId`, `cli`, `command`, `model`, `effort`, `permissionMode`, `repository` (`clone` with an https `url` and `fullName`, `path`, or `none`), `branch`, `baseRef`, `worktree`, `prompt`, `report: {url, token}`, `cols`, `rows`, `native?` (`native-agent` only) |
| `prompt` | `sessionId`, `text` |
| `interrupt` | `sessionId` |
| `session.stop` | `sessionId` |
| `session.settings` | `sessionId`, `permissionMode?`, `model?`, `effort?` |
| `permission.decision` | `requestId`, `sessionId`, `decision` (the JSON the CLI's hook prints) |
| `terminal.attach` / `terminal.detach` | `sessionId` (+ `cols`, `rows` on attach) |
| `terminal.input` | `sessionId`, `data` (base64) |
| `terminal.resize` | `sessionId`, `cols`, `rows` |
| `error` | `code`, `message` |

### Hooks

`session.start.report` carries the same per-session reporting token a container
session's hook script uses. The runner may post the CLI's hooks to
`report.url` over HTTPS (exactly as a container does), or relay them as `hook`
and `permission.request` frames. Both land in the same code
(`lib/agents/session-hook-ingest.ts`).

### Polaris's own agent (`native-agent`)

A runner that lists `native-agent` in `capabilities.features` runs Polaris's own
agent (`cli: "polaris-native"`, the `polaris-agent` program) as it runs any
CLI. Its `session.start` carries `native`:

- `bundle: {path, sha256, bytes}`: where the agent is on this Polaris
  (`/api/agents/native/bundle`) and the digest it must have. The runner fetches
  the path from the address it already dials, never an address in the frame,
  checks the SHA-256 against the one the frame carried over the authenticated
  socket (not a header of the download), and keeps it by digest under its own
  folder, so the next session with the same build starts without a download.
- `env`: the launch variables (`POLARIS_URL`, `POLARIS_SESSION_ID`,
  `POLARIS_SESSION_TOKEN`, `POLARIS_MODEL`, `POLARIS_REPOSITORY`,
  `POLARIS_EFFORT`), exactly these names, each one line. The runner adds its
  own `POLARIS_WORKDIR`, `POLARIS_STATE_DIR` and `POLARIS_PLACE=computer`,
  writes the session's `mcp.json` (Polaris's `/api/mcp` with the session token)
  into the state folder, and starts `node <bundle>` in a terminal with the
  managed Node first on the PATH. The token travels only in the environment,
  never on a command line or in a log.

A runner without the feature (an older desktop app) never gets such a start:
the composer shows Polaris native disabled for that computer ("Update the app
on that computer") and a start that names it is refused with the same advice.

### Local models (`local-models`)

A runner that lists `local-models` in `capabilities.features` looks for model
servers on its own computer and runs Polar Chat turns on them. Every field
below is optional, so a server or a runner without the feature ignores it.

- `capabilities.localModels[]`: `{server, host, models[] {id, name?, size?}}`
  (`size` is the weights in bytes, from Ollama's listing), with
  `server` one of `ollama` (port 11434, `/api/tags`), `lmstudio` (1234),
  `vllm` (8000), `llamacpp` (8080), `jan` (1337), `gpt4all` (4891),
  `koboldcpp` (5001), `localai` (8080), `textgen` (text-generation-webui,
  5000), `tabbyapi` (5000), `aphrodite` (2242) or `sglang` (30000), all but
  Ollama listed from `/v1/models`. A shared port is probed once and told apart
  by the listing's `owned_by` (`llamacpp`, `user`, `tabbyAPI`; LocalAI's
  entries carry none), else it is the first of them in that order.
  `host` is `loopback` or a private address the person added. Re-sent when
  the listing changes (checked every 60 s).
- `welcome.localServers[]`: the `server` kinds this Polaris reads. The runner
  reports only those; a `welcome` without it (an older server) gets the first
  four only, which every server reads.
- `capabilities.lanHosts[]`: the private addresses the runner currently
  allows. Empty or absent means loopback only.
- `local.config` (server -> runner): `lanHosts[]`, the person's list from Your
  computers. Only sent to a runner announcing the feature. The runner keeps
  only private, link-local or unique-local IP literals (never a name, which
  can resolve anywhere) and answers with a fresh `capabilities`.
- `chat.turn` with `local: {server, host, model, tools?, conversation?,
  options?}`: run the turn on that server, streamed back as `chat.event`:
  Ollama through its own `/api/chat` (the only route that takes the context
  per request), the others through their OpenAI-compatible
  `/v1/chat/completions`. A `host` that is neither loopback nor in the
  runner's own list is refused without dialing.
  `tools[] {name, description?, parameters}` are offered as `tools`; the model
  only asks for a call (`tool-call` events, then `finish` with `tool-calls`),
  Polaris runs it and sends the next turn with the result in `conversation`
  (`user`, `assistant` with `calls[] {callId, name, input}`, and `tool` with
  `callId`). A server or model that refuses `tools` with a 400 is asked again
  with the tools described in the system prompt instead; it writes each call
  as a `<tool_call>{"name", "arguments"}</tool_call>` block, which the runner
  repairs where small models slip, checks against the tool's schema and sends
  as a `tool-call` like a native one. The runner remembers that model and
  goes straight to the prompt next time.
- `local.options` (all optional, `local-models/params.ts` in core):
  `contextLength`, `temperature`, `topP`, `topK`, `minP`, `repeatPenalty`,
  `presencePenalty`, `frequencyPenalty`, `maxTokens`, `stop`, `seed`. Ollama
  gets them as `options` (`num_ctx`, ...), the context capped at what
  `/api/show` says the model was trained for; LM Studio, vLLM and llama.cpp get
  the samplers each one documents and no context, which they set at load
  time. The server sends 8192 for a turn without tools and up to 32768 for one
  with tools, as far as the model stays as well placed on the card, and never
  a smaller context than it sent that model before, so Ollama does not load
  it again. An older runner drops the field.
- `chat.event` `error` codes on a local turn: `unreachable` (nothing answers
  at the port), `model-missing` (404, or the server says the model is not
  loaded), `rate-limited` (429), `not-installed` (host not allowed), `failed`
  (anything else).

### Installing models (`local-install`)

A runner that lists `local-install` puts models on its computer in one click.
Prior art: LM Studio's GPU offload hint, llmfit's "what fits this machine",
Ollama's memory estimate (`llm/memory.go`) and pull API, Jan and GPT4All's
one-click model hubs, Open WebUI's model pulls.

- `capabilities.hardware`: `{cpu {model, cores}, ramBytes, gpus[] {vendor,
  name, vramBytes, unified}, freeDiskBytes?}`. NVIDIA from `nvidia-smi`, other
  Windows adapters from the display-class registry keys (real VRAM, not WMI's
  4 GiB cap), AMD on Linux from `/sys/class/drm`, Apple silicon as one unified
  GPU. Re-read at most every 5 minutes.
- `capabilities.localRuntime`: `{version, running}`, present only when Polaris
  installed the runtime itself. A person's own Ollama is only seen in
  `localModels` and is used as it is.
- `capabilities.localJobs[]`: `{kind runtime|pull, tag?, step, received?,
  total?, code?, checked?}`, the newest 8. `step` is `download`, `verify`,
  `install`, `pull`, `paused`, `failed` or `done`; `code` is `offline`,
  `checksum`, `disk`, `unsupported`, `blocked`, `install`, `registry` or
  `not-found`; `checked` is set on a done pull whose weights were compared
  against a Hub SHA-256 (see `hf-pull` below). Re-sent at most every 1.5 s
  while something changes.
- `local.install` (server -> runner): `{requestId, action}` with `action` one
  of `runtime` (install when missing and start), `uninstall {models}`,
  `pull {tag, sizeBytes}` (installs the runtime first when nothing answers),
  `pull-hf {ref, sizeBytes, fileBytes, sha256}` (see `hf-pull` below),
  `stop {tag, keep}` (`keep` is a pause: pulling again resumes) and
  `remove {tag}`. `tag` is an Ollama tag (`name:tag`) or a Hub reference
  (`hf.co/<owner>/<name>:<quant>`, `pullableRefSchema`).

The runtime is Ollama's own portable archive from its GitHub release
(`@polaris/core` `toolchain/ollama.ts`), pinned by SHA-256 and checked before
it is unpacked by the system `tar`, installed under `<userData>/toolchain`
with no admin rights or installer window, and run as `ollama serve` on
127.0.0.1:11434 with its models in `<userData>/models`. An AMD GPU gets the
vendor's ROCm pack unpacked over it. Pulls use Ollama's `/api/pull`, which
checks every blob's digest. A pull is refused before it starts when the disk
cannot hold it with a 5% and 1 GiB margin.

The catalog of models offered, with the size of each quantization, is
`@polaris/core` `local-models/catalogue.json`. The dashboard reads the newest
from the repository's main branch (validated, 512 KiB at most) and falls back
to the copy in the build, so a model is added without a release. Which fits
is estimated from the weights, a KV cache for 8192 tokens and a fixed
overhead, placed on the GPU first, and a speed class from memory bandwidth.

### Hub pulls (`hf-pull`)

The Model marketplace is the one place to search for an open-weight model, and
a computer is one of the places it can be downloaded to (the other is a
managed server, pulled through `local-models/downloads.ts` instead of this
protocol). A runner that lists `hf-pull` in `capabilities.features` pulls one
quantization of a Hugging Face GGUF repository into its own Ollama from
there, outside the fixed catalog above.

- `local.install` `pull-hf`: `{ref, sizeBytes, fileBytes, sha256}`. `ref` is
  the `hf.co/<owner>/<name>:<quant>` name Ollama pulls and lists once done
  (`pullableRefSchema` in `@polaris/core`); `sizeBytes` is everything the pull
  writes (the GGUF plus a vision projector, when the repository carries one);
  `fileBytes` and `sha256` are the GGUF file's own size and digest as the Hub
  publishes them, or a null `sha256` when the file sits outside Hub LFS and so
  has none to compare. Installs the runtime first when nothing answers, like
  `pull`.
- The runner pulls through the same Ollama `/api/pull` as `pull`, which checks
  every blob against its own manifest; once it reports success the runner
  also compares the manifest's digest for the GGUF layer against the Hub's
  `sha256` (skipped when it is null). A mismatch deletes the tag it just
  pulled and reports `failed` with `checksum`, rather than leaving a quietly
  wrong download installed. A match reports `done` with `checked: true` on
  the job, carried onto the marketplace's own download view.
- A computer whose runner has not announced `hf-pull` (an older desktop app)
  is listed among the person's download targets with reason `update-desktop`
  instead of being offered a pull.

### Loading models (`local-engine`)

A runner that lists `local-engine` also takes, on `local.install`:

- `load {tag, settings, llama?}`: keep `settings` (`engine` `auto`, `ollama`
  or `llamacpp`, `contextLength?`, `gpuLayers?`, `keepAliveMinutes?` with 0
  meaning until unloaded) and load the model. `llama` is the llama.cpp release
  offered: `{build, slowerThan, variants[] {device, files[] {name, sha256}}}`.
  No address travels: the desktop builds it under the official releases and
  accepts only the file names it expects for itself (`llamaCandidates`).
- `unload {tag}` and `stop-engine` (every model, llama.cpp and the Ollama
  Polaris runs; a load or a turn starts them again).

`capabilities.localEngine` answers: `stopped`, `loaded[]` (tag, engine, why,
memory, context), `llama {build?, bad[]}`, `loading?`, `settings[]` and
`speeds[]` (measured on each load). llama.cpp runs the same weights file
Ollama keeps, on loopback, with a random key. A newer build is kept only when
it loads the model and is not slower than `slowerThan` of the last one. A
runner without the feature is never sent any of these.

### Saving the work (`save-work`)

When a session left to finish on its own is done, the server sends `work.save`
(`requestId`, `sessionId`, `request {branch, defaultBranch, message}`). The
runner commits what is in the worktree it made for that session and pushes it to
`branch` with the computer's own git sign-in: no credential travels. It never
forces, never pushes to the default branch and never opens a sign-in window. It
answers `work.answer`: `clean`, `pushed`, `refused`, `rejected`, `noauth`,
`failed` or `missing`.

### Carrying a session on

A `session.start` for a session that already ran goes on in the worktree it has,
with the work in it, and `resume` names the conversation its agent reopens; an
agent that does not have it starts a new one. A session the server takes for
live and a heartbeat no longer lists is ended, and one left to finish on its own
is started again.

### Using the computer (`computer-control`)

A runner lists `computer-control` only while the person has it switched on at that computer. It then takes `computer.run` (`requestId`, `taskId`, `op`) and answers `computer.answer`. The shapes are in `computer-control.ts` of `@polaris/core`. Which apps may be used is decided and asked on the computer; the server cannot grant it.

## How it runs inside Polaris

- `apps/web/ws-server.mjs` routes upgrades by path: `/api/deploy/ws` for
  terminals, `RUNNER_SOCKET_PATH` for runners, handed to one `RunnerRelay`
  (`packages/core/src/runner-relay.ts`) through `apps/web/runner-sidecar.mjs`.
- The relay checks the credential, then posts every frame except terminal
  output to `POST /api/computers/relay` (loopback, internal key; ops `auth`,
  `presence`, `frame`, `command`, `output`).
- A command from any node reaches the runner's node through
  `lib/computers/computer-commands.ts`: direct to the local sidecar
  (`POST /runner/send`), otherwise `pg_notify('polaris_runner', ...)`, with
  commands too large for a NOTIFY parked in `AgentRunnerCommand` (collected
  once, swept after 5 minutes).
- Terminals: an `agent` ticket for a computer session redeems to the runner and
  session. When the viewer's sidecar holds the runner, output goes straight
  from the relay to the viewer. Otherwise the viewer's node sends a `watch`
  command to the runner's node (renewed every 30 s, expired after 90 s
  without renewal); that node posts each chunk to its web app, which sends it
  over `pg_notify('polaris_runner_term', ...)` in pieces under the NOTIFY
  limit; the viewer's web app hands it to its sidecar on `POST /runner/output`.
  Each remote watch holds at most 256 KiB in flight and drops output past that,
  like a slow local viewer. Input and resize travel as ordinary commands, in
  order.
