# BUG-0149: A Minecraft server's console filled with RCON connections, one every few seconds all day

- Area: Game servers
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: a Forge 1.20.1 server's log shows `Thread RCON Client /0:0:0:0:0:0:0:1 started` and `... shutting down` every 1-3 seconds, the client counter near #1000)

## Seen

The server's console, the one the owner reads, was a wall of line pairs:

```
[RCON Listener #1/INFO]: Thread RCON Client /0:0:0:0:0:0:0:1 started
[RCON Client /0:0:0:0:0:0:0:1 #948/INFO]: Thread RCON Client /0:0:0:0:0:0:0:1 shutting down
```

all day, with or without anybody looking at the server. Each pair is a thread
the server starts and stops.

## Cause

- Every command Polaris sent a Java server was its own `rcon-cli <command>`
  inside the container (`sendOneCommand` in `lib/minecraft/service.ts`), and
  every run of that tool is one RCON connection: connect, authenticate, one
  command, hang up. The players list, status, the side panel, announcements,
  ranks, events, challenges, x-ray traps and the live display all go through
  it, several of them on timers of a few seconds.
- Reading the world rules was a shell running `rcon-cli gamerule ...` once per
  rule (a connection each), and reading players' levels one per player.
- Who is playing was read for the live feed every 3 seconds for as long as any
  tab was connected, including a dashboard left open in a background tab.

## Changed

- `dashboard/apps/game-servers/src/lib/minecraft/rcon-session.ts` (new): one
  long-lived console session per running Java server, shared by every caller
  in the process. It is the image's own `rcon-cli`, started once in the
  container in its interactive mode on plain pipes, so there is one
  authenticated RCON connection for as long as it lives. No RCON port is
  published and the password never leaves the container, exactly as before.
  Requests are serialized (one in flight, a queue bounded at 64), each answer
  is read up to the tool's next prompt, a timeout or anything out of step ends
  the session instead of trusting it, and a session that will not open is
  retried after a backoff of 1 s doubling to 30 s while commands go one
  connection each in the meantime. At most 64 sessions; one idle for a minute
  is closed; a server Polaris means to be stopped has its session closed. A
  command the game may have received is never sent twice.
- `dashboard/apps/game-servers/src/lib/minecraft/service.ts`: `say`,
  `sayEach`, `sayAll`, `runServerCommand` and everything built on them use the
  session when the machine can run it, and fall back to the old path
  otherwise. Player levels are read over it too.
- `dashboard/apps/game-servers/src/lib/minecraft/rules-service.ts`: the world
  rules are read with `sayEach` (one connection) instead of one per rule.
- `dashboard/packages/deploy/src/ports.ts`, `dashboard/apps/web/src/lib/deploy/ports-ssh.ts`,
  `ports-hostd.ts`: `exec` on a registered machine honors `tty: false`
  (`docker exec -i`, no PTY) and both ports say so (`execPipes`). A game-servers
  app running on a Polaris older than this keeps sending one connection per
  command to a registered machine; the local machine's daemon always honored it.
- `dashboard/apps/game-servers/src/lib/console-stream.ts`: the console view
  leaves out the connect and disconnect lines of loopback RCON clients
  (`isRconNoise`), so the log already written, and any server still reached
  one command at a time, stop flooding it. Connections from any other address
  still show. The raw log the checks read is unchanged.
- `dashboard/apps/game-servers/src/components/use-game-presence.ts`: a tab
  hidden for 30 s stops following who is playing and keeps showing the last
  reading; `lib/games-presence.ts` reads every 5 s instead of 3 s, the same as
  a server page's roster poll.

How panels and RCON clients built for polling do it: one authenticated
connection per server, one request at a time, reconnect with backoff
(Pterodactyl's and Crafty's consoles, mcrcon, rcon-client); request ids and
the packet framing are the tool's (Source RCON).

## Verified

- `apps/web/test/apps/game-rcon-session.test.ts`, against a fake game speaking
  Source RCON over TCP and a stand-in for `rcon-cli` 1.7.8's interactive mode:
  40 concurrent commands over one connection, never two in flight, each
  answered as its own; a fresh connection after the server hangs up (the
  command in flight is reported, not resent) and after the tool exits; null
  and no retry inside the backoff when nothing listens; a timeout ends the
  connection; lines that would be read as two commands are refused; the pool
  keeps its bound; the engine's multiplexed exec framing is read.
- `apps/web/test/apps/game-rcon-session-service.test.ts`: `runServerCommand`,
  `say`, `sayEach`, `sayAll` and the world rules all go through one session and
  run no one-shot `rcon-cli`; a stopped server opens none.
- `apps/web/test/apps/console-stream.test.ts`: loopback connection lines are
  left out of the console and kept in the log.
- Not exercised: a real Minecraft container. Docker is not available on the
  development machine, so the interactive `rcon-cli` over the host daemon's
  exec stream and over SSH has only been checked against its source
  (itzg/rcon-cli `cli/entry.go`) and the fakes above.

## If it happens again

The server's console lines around the pairs (address and client number), the
dashboard log around the same time, and whether the server is on this machine
or a registered one.
