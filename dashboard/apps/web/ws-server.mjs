/**
 * Deploy terminal WebSocket sidecar.
 *
 * Next standalone has no custom server, so interactive terminals run in this
 * small process launched alongside `node server.js` by the entrypoint. It listens
 * on an internal port (never published); the reverse proxy forwards
 * /api/deploy/ws to it. Auth is a one-shot ticket presented over
 * Sec-WebSocket-Protocol (the browser cannot set an Authorization header on a
 * WebSocket); the ticket is redeemed and burned here, and the authorized target
 * and container are derived server-side - the client never sends the exec command.
 *
 * Three kinds of terminal arrive here. A container terminal is opened through
 * polaris-hostd on the local box. A server terminal is an SSH shell on a
 * registered Host. A docker terminal is an interactive exec on a container
 * reached over its connection's own Docker transport, for the engines the daemon
 * does not broker. The credentials for the last two come back from the redeem
 * call, since only the web app can decrypt them.
 */

import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { HostdClient } from "@polaris/hostd-client";
import {
    clampDim,
    classifySshFailure,
    openCommandPty,
    openRootShell,
    openShell,
    openSshClient
} from "@polaris/ssh";
import {
    DockerDriver,
    socketTransport,
    sshTransport,
    streamRpc,
    tcpTransport
} from "@polaris/docker";
import {
    ACCOUNT_ENDED,
    DEFAULT_IDLE_MINUTES,
    DEFAULT_SCROLLBACK_BYTES,
    attachServerShell,
    sendPaced,
    viewerFlow,
    createSessionRegistry,
    endedAccounts,
    positiveInt,
    readBody,
    safeEqual,
    sessionsRequest
} from "./terminal-sessions.mjs";
import { followConsole } from "./console-follow.mjs";
import { RUNNER_LIMITS, RUNNER_SOCKET_PATH, createRunnerSidecar } from "./runner-sidecar.mjs";
import {
    TERMINAL_CLOSE,
    TERMINAL_LIMITS,
    TERMINAL_SOCKET_PATH,
    createTerminalRelay
} from "./terminal-relay.mjs";
import { SUPPORT_LIMITS, SUPPORT_SOCKET_PATH, createSupportRelay } from "./support-relay.mjs";
import {
    DESKTOP_RDP_PATH,
    DESKTOP_VNC_PATH,
    createDesktopGateway,
    createVolumeSpentSet,
    desktopCallbacks,
    gatewayDir,
    gatewaySecret,
    probeRequest,
    sharedTicketKey,
    ticketKey
} from "./desktop-gateway.mjs";
import os from "node:os";

const port = Number(process.env.POLARIS_WS_PORT || 3001);
const appPort = Number(process.env.PORT || 3000);
const internalKey = process.env.POLARIS_AUTH_SECRET || "";

/**
 * Server shells outlive their socket (see terminal-sessions.mjs). The limits
 * have defaults here because an existing install never gets new variables; the
 * per-user cap is an administrator setting the web app sends with each ticket.
 */
const sessions = createSessionRegistry({
    idleMs: positiveInt(process.env.POLARIS_TERMINAL_IDLE_MINUTES, DEFAULT_IDLE_MINUTES) * 60_000,
    scrollbackBytes: positiveInt(
        process.env.POLARIS_TERMINAL_SCROLLBACK_BYTES,
        DEFAULT_SCROLLBACK_BYTES
    )
});
setInterval(() => sessions.sweep(), 60_000).unref();

// An update stops this process. Ending every shell first closes each SSH
// connection properly, so the server hangs its shell up at once rather than
// when its TCP keepalive notices, and every open browser is told the terminal
// ended instead of seeing a bare drop.
for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => {
        sessions.endAll(1001, "session ended");
        terminals.endAll(1001, "going away");
        support.endAll();
        for (const ws of liveTerminals.keys()) ws.close(1001, "session ended");
        setTimeout(() => process.exit(0), 500).unref();
    });
}

/**
 * The container and agent terminals open right now, by the account that opened
 * them. Server shells are in `sessions`; these end with their socket, so they
 * are only tracked while it is open.
 *
 * Either kind is ended when its account is (VULN-0038): the web app says so
 * when it bans an account or ends its sessions (`end-user` below), and in case
 * that call never arrives - this process restarting, the web app's call
 * failing - every account holding a terminal is asked about once a minute.
 */
const liveTerminals = new Map();

function endUser(userId) {
    let ended = sessions.endUser(userId) + support.endUser(userId);
    for (const [ws, owner] of liveTerminals) {
        if (owner !== userId) continue;
        liveTerminals.delete(ws);
        ws.close(ACCOUNT_ENDED, "account ended");
        ended += 1;
    }
    return ended;
}

setInterval(() => void checkStanding(), 60_000).unref();

async function checkStanding() {
    const userIds = [...new Set([...sessions.userIds(), ...liveTerminals.values()])];
    // The web app restarting or busy answers none: asked again in a minute.
    const ended = await endedAccounts({
        base: `http://127.0.0.1:${appPort}`,
        internalKey,
        userIds
    });
    for (const userId of ended) endUser(userId);
}

// The same port also answers the web app's loopback calls that list, rename and
// close a user's sessions - the sidecar is the only process holding them.
const server = createServer((req, res) => void handleInternal(req, res));
server.listen(port);

/** Runner sockets and the terminals of sessions on a person's own computer. */
const runners = createRunnerSidecar({ appPort, internalKey });
setInterval(() => runners.sweep(), 5_000).unref();

const wss = new WebSocketServer({
    noServer: true,
    // Accept and echo the offered subprotocol (the ticket token).
    handleProtocols: (protocols) => [...protocols][0] ?? false
});
const runnerWss = new WebSocketServer({
    noServer: true,
    maxPayload: RUNNER_LIMITS.frameBytes + 1024
});

/** Polaris Terminal's remote-control relay (terminal-relay.mjs). */
const terminals = createTerminalRelay({
    node: os.hostname(),
    app: async (body) => {
        const res = await fetch(`http://127.0.0.1:${appPort}/api/terminal/relay`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-internal-key": internalKey },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10_000)
        });
        if (!res.ok) throw new Error(`terminal relay answered ${res.status}`);
        return res.json();
    }
});
setInterval(() => terminals.sweep(), 5_000).unref();
setInterval(() => void terminals.checkStanding(), 60_000).unref();
const terminalWss = new WebSocketServer({
    noServer: true,
    maxPayload: TERMINAL_LIMITS.frameBytes + 1024,
    // A browser viewer offers its ticket as the subprotocol; echo it back.
    handleProtocols: (protocols) => [...protocols][0] ?? false
});

/**
 * Remote support (support-relay.mjs): a helped computer and the person helping
 * it, joined by session, every frame end-to-end encrypted.
 */
const support = createSupportRelay({
    app: async (body) => {
        const res = await fetch(`http://127.0.0.1:${appPort}/api/deploy/remote-support`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-internal-key": internalKey },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10_000)
        });
        if (!res.ok) throw new Error(`remote support answered ${res.status}`);
        return res.json();
    }
});
setInterval(() => support.sweep(), 5_000).unref();
setInterval(() => void support.checkStanding(), 60_000).unref();
const supportWss = new WebSocketServer({
    noServer: true,
    maxPayload: SUPPORT_LIMITS.frameBytes + 1024,
    // Both ends offer their ticket as the subprotocol; echo it back.
    handleProtocols: (protocols) => [...protocols][0] ?? false
});

/**
 * Remote desktops (desktop-gateway.mjs): RDP and VNC sessions to the computers
 * the dashboard signed a ticket for. Their sockets count as live terminals, so
 * an ended account's sessions are closed with the rest.
 */
const desktopSecret = gatewaySecret();
const desktopKey = ticketKey(desktopSecret);
// The dashboard signs with the key on the volume it shares with the standalone
// gateway whenever that volume is mounted, so the sidecar - the fallback while
// that gateway is missing or down - accepts that key as well as its own.
// Tickets are spent on the same volume, so one used against the standalone
// gateway is refused here too.
const desktopSharedKey = sharedTicketKey(`${gatewayDir()}/secret`);
const desktops = createDesktopGateway({
    key: () => [desktopKey, desktopSharedKey()],
    live: liveTerminals,
    spent: createVolumeSpentSet(gatewayDir()),
    ...desktopCallbacks({
        base: process.env.POLARIS_DESKTOP_CALLBACK_URL || `http://127.0.0.1:${appPort}`,
        internalKey: desktopSecret
    })
});

/** The Remote desktops app's Check: whether a computer answers, the same dial a session makes. */
async function desktopProbe(req) {
    let input = null;
    try {
        input = probeRequest(JSON.parse(await readBody(req, 32 * 1024)));
    } catch {
        input = null;
    }
    if (!input) return { status: 400, body: { error: "invalid body" } };
    return { status: 200, body: await desktops.probe(input) };
}
const desktopWss = new WebSocketServer({
    noServer: true,
    maxPayload: 4 * 1024 * 1024,
    // A VNC viewer offers its ticket as the subprotocol; echo it back.
    handleProtocols: (protocols) => [...protocols][0] ?? false
});

// Several kinds of socket share the port, told apart by path: terminals, the
// runners on people's own computers, remote support and remote desktops (under the same edge
// prefix, so the existing router reaches them).
server.on("upgrade", (req, socket, head) => {
    const path = new URL(req.url ?? "/", "http://sidecar").pathname;
    const target =
        path === RUNNER_SOCKET_PATH
            ? runnerWss
            : path === TERMINAL_SOCKET_PATH
              ? terminalWss
              : path === SUPPORT_SOCKET_PATH
                ? supportWss
                : path === DESKTOP_RDP_PATH || path === DESKTOP_VNC_PATH
                  ? desktopWss
                  : path === "/api/deploy/ws"
                    ? wss
                    : null;
    if (!target) {
        socket.destroy();
        return;
    }
    target.handleUpgrade(req, socket, head, (ws) => target.emit("connection", ws, req));
});
runnerWss.on("connection", (ws, req) => runners.acceptRunner(ws, req));
desktopWss.on("connection", (ws, req) => {
    ws.on("error", (err) =>
        console.error(`polaris ws: remote desktop socket error - ${err?.message ?? err}`)
    );
    const path = new URL(req.url ?? "/", "http://sidecar").pathname;
    if (path === DESKTOP_VNC_PATH) void desktops.acceptVnc(ws, req);
    else desktops.acceptRdp(ws);
});
terminalWss.on("connection", (ws, req) => {
    ws.on("error", (err) =>
        console.error(`polaris ws: terminal relay socket error - ${err?.message ?? err}`)
    );
    const header = String(req.headers.authorization ?? "");
    const role = new URL(req.url ?? "/", "http://sidecar").searchParams.get("role") ?? "";
    const headers = {};
    for (const name of ["x-forwarded-for", "x-real-ip", "user-agent"]) {
        const value = req.headers[name];
        if (typeof value === "string") headers[name] = value.slice(0, 1024);
    }
    // A browser cannot send an Authorization header, so the web screen's
    // one-shot ticket arrives as the subprotocol instead.
    const token =
        role === "viewer"
            ? String(req.headers["sec-websocket-protocol"] ?? "")
                  .split(",")[0]
                  .trim()
            : header.startsWith("Bearer ")
              ? header.slice(7).trim()
              : "";
    const handlers = terminals.accept(ws, { role, token, headers });
    // The protocol is JSON text frames only.
    ws.on("message", (data, isBinary) => {
        if (isBinary) ws.close(TERMINAL_CLOSE.protocol, "text frames only");
        else handlers.message(data.toString("utf8"));
    });
    ws.on("close", () => handlers.close());
});

supportWss.on("connection", (ws, req) => {
    ws.on("error", (err) =>
        console.error(`polaris ws: remote support socket error - ${err?.message ?? err}`)
    );
    const role = new URL(req.url ?? "/", "http://sidecar").searchParams.get("role") ?? "";
    const token = String(req.headers["sec-websocket-protocol"] ?? "")
        .split(",")[0]
        .trim();
    const handlers = support.accept(ws, { role, token });
    ws.on("message", (data, isBinary) => handlers.message(data, isBinary));
    ws.on("close", () => handlers.close());
});

server.on("listening", () => console.error(`polaris deploy ws sidecar on :${port}`));

wss.on("connection", async (ws, req) => {
    ws.on("error", (err) => console.error(`polaris ws: socket error - ${err?.message ?? err}`));
    const token = (req.headers["sec-websocket-protocol"] || "").split(",")[0]?.trim();
    const ticket = token ? await redeem(token) : null;
    // A game server's console is output only, and never opens an exec.
    if (ticket && ticket.mode === "console") {
        await followConsole(ticket, ws, {
            openLogs: (options) => new HostdClient().deployLogs(options),
            live: liveTerminals
        });
        return;
    }
    const interactive = ["terminal", "ssh", "ssh-root", "docker", "agent", "agent-shell", "host-command"];
    if (!ticket || !interactive.includes(ticket.mode)) {
        console.error(
            `polaris ws: rejecting connection - ${token ? "ticket redeem failed / wrong mode" : "no ticket"}`
        );
        ws.close(4001, "invalid ticket");
        return;
    }

    if (ticket.mode === "ssh" || ticket.mode === "ssh-root") {
        await attachServerShell(sessions, openSshSession, ticket, ws);
        return;
    }

    // A session running on somebody's own computer, reached through its runner.
    if (ticket.mode === "agent" && ticket.runner) {
        liveTerminals.set(ws, ticket.userId);
        ws.on("close", () => liveTerminals.delete(ws));
        await runners.openTerminal(ticket, ws);
        return;
    }

    // An agent session on a pool server is reached over that server's engine,
    // which the ticket names; one on this box goes through the daemon.
    const session =
        ticket.mode === "host-command"
            ? await openSshSession(ticket, ws)
            : ticket.mode === "docker"
            ? await openDockerSession(ticket, ws)
            : ticket.mode === "agent" && ticket.docker
              ? await openDockerSession(ticket, ws, ATTACH_TO_AGENT)
              : ticket.mode === "agent-shell" && ticket.docker
                ? await openDockerSession(ticket, ws, shellBeside(ticket.targetId, ticket.shell))
                : ticket.mode === "agent-shell"
                  ? await openContainerSession(ticket, ws, false, shellBeside(ticket.targetId, ticket.shell))
                  : await openContainerSession(ticket, ws, ticket.mode === "agent");
    if (!session) return;
    // The browser left while the shell was opening (a closed dialog, a
    // reload): its close already fired, so nothing below would ever end this
    // one - end it here instead of leaving an exec running with no viewer.
    if (ws.readyState !== ws.OPEN) {
        session.close();
        return;
    }
    liveTerminals.set(ws, ticket.userId);

    const flow = viewerFlow(ws, session.stream);
    session.stream.on("data", (chunk) => sendPaced(ws, session.stream, chunk, flow.held));
    session.stream.on("close", () => ws.close());
    session.stream.on("error", () => ws.close());

    ws.on("message", (data, isBinary) => {
        if (!isBinary) {
            // Text frames are control messages: { resize: { cols, rows } } or ping.
            try {
                const msg = JSON.parse(data.toString());
                if (msg && msg.resize) {
                    session.resize(msg.resize.cols, msg.resize.rows);
                    return;
                }
                if (msg && msg.ping) return;
                if (flow.control(msg)) return;
            } catch {
                // Not JSON: fall through and treat as input bytes.
            }
        }
        session.stream.write(data);
    });

    ws.on("close", () => {
        liveTerminals.delete(ws);
        session.close();
    });
});

/** The web app's loopback calls on a user's sessions (see `sessionsRequest`). */
async function handleInternal(req, res) {
    const url = new URL(req.url ?? "/", "http://sidecar");
    if (url.pathname.startsWith("/terminal/")) {
        const key = String(req.headers["x-internal-key"] ?? "");
        let answer = { status: 403, body: { error: "forbidden" } };
        if (req.method === "POST" && internalKey && safeEqual(key, internalKey)) {
            let body = null;
            try {
                body = JSON.parse(await readBody(req, TERMINAL_LIMITS.frameBytes + 4096));
            } catch {
                body = null;
            }
            answer = terminals.internal(url.pathname, body) ?? {
                status: 404,
                body: { error: "not found" }
            };
        }
        res.writeHead(answer.status, { "content-type": "application/json" });
        res.end(JSON.stringify(answer.body));
        return;
    }
    if (url.pathname === "/desktop/probe") {
        const key = String(req.headers["x-internal-key"] ?? "");
        const answer =
            req.method === "POST" && internalKey && safeEqual(key, internalKey)
                ? await desktopProbe(req)
                : { status: 403, body: { error: "forbidden" } };
        res.writeHead(answer.status, { "content-type": "application/json" });
        res.end(JSON.stringify(answer.body));
        return;
    }
    if (url.pathname.startsWith("/runner/")) {
        const key = String(req.headers["x-internal-key"] ?? "");
        const answer =
            req.method === "POST" && internalKey && safeEqual(key, internalKey)
                ? await runners.internal(url.pathname, (limit) => readBody(req, limit))
                : { status: 403, body: { error: "forbidden" } };
        const { status, body } = answer ?? { status: 404, body: { error: "not found" } };
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
        return;
    }
    const { status, body } = await sessionsRequest(
        sessions,
        internalKey,
        {
            method: req.method,
            url: new URL(req.url ?? "/", "http://sidecar"),
            key: String(req.headers["x-internal-key"] ?? ""),
            readBody: () => readBody(req)
        },
        { endUser }
    );
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
}

/**
 * A container terminal, opened through the host daemon on the local box.
 *
 * `agent` attaches to the tmux session a coding agent is running in rather than
 * opening a shell beside it. That is the whole difference between watching the
 * agent and standing in the same container as it: attaching shows what it is
 * doing right now and lets somebody type at it, and detaching leaves it running.
 * The name is fixed by Polaris when the session starts, so it is not something a
 * client gets to name.
 *
 * It is attached through a shell, for one reason: TERM.
 *
 * An exec on a container inherits the container's environment, and a container
 * has no TERM unless its image set one - which the Node image does not. `tmux
 * attach-session` will not open a terminal it cannot look up, so it refused,
 * exited, and took the socket with it. What somebody saw was an empty black box
 * where the agent should have been, on a session whose agent was running the
 * whole time - and "See its screen", which reads the pane rather than attaching
 * to it, kept working and made it look like the terminal alone was broken.
 *
 * Only when there is nothing usable there already, so a container that does set
 * one keeps it. And a failure to attach ends in a shell with a sentence in it
 * rather than in a closed socket: standing in the container is worth more than
 * a box that goes away.
 */
const ATTACH_TO_AGENT = [
    "/bin/sh",
    "-c",
    [
        // Whichever terminal description this container actually carries.
        //
        // Naming one was not enough. A container gets no TERM unless its image
        // set one, and tmux will not open a terminal it cannot look up - but
        // WHICH descriptions exist depends on what the base image's ncurses
        // package shipped, and that is not something to assert from here. So
        // each is tried in turn and the first that works wins: the one already
        // set if there is one, then the two a terminal emulator would ask for,
        // then the one tmux uses for its own panes, then the last-resort entry
        // that every ncurses install has.
        // The mouse, on this session rather than the server, before attaching.
        // tmux starts with it off, and an attached client is drawn on the
        // alternate screen - where xterm.js, finding no mouse tracking, turns
        // every turn of the wheel into up and down arrows and types them at
        // the agent. Scrolling back through what it said was impossible, and
        // each try was a burst of keystrokes into a prompt that was busy
        // already. With it on, the wheel scrolls tmux's history, or reaches
        // an agent that asked for the mouse itself. At every attach, so a
        // session already running gets it too. Text is selected with Shift
        // held (Option on a Mac).
        "tmux set-option -t polaris-agent mouse on >/dev/null 2>&1;",
        'u=; for t in "$TERM" xterm-256color screen xterm ansi; do',
        // `dumb` is a terminal with no cursor addressing, so tmux refuses it
        // like a missing one - and it is what a stripped environment leaves
        // behind. Skipped rather than tried, so it costs no error line.
        '  { [ -n "$t" ] && [ "$t" != dumb ]; } || continue;',
        // Remembered, so the shell below inherits a terminal name rather than
        // the empty one this exec started with. A shell with no TERM is one
        // nobody can run an editor or a pager in, and the last candidate tried
        // is the most conservative entry there is - which is the right thing to
        // hand a plain shell even when it was not enough for tmux.
        '  u="$t"; TERM="$t" tmux attach-session -t polaris-agent && exit 0;',
        "done;",
        // Reached only when none of them opened. tmux has already said why on
        // this same terminal, above this line.
        'echo "polaris: could not attach to the agent terminal. This shell is inside the same container.";',
        '[ -n "$u" ] && { TERM="$u"; export TERM; };',
        // And it is a shell somebody can work in, as the account the agent runs
        // as rather than as root. The agent installs into a prefix inside its
        // own home, so a root shell with the image's PATH does not have the tool
        // that is running two feet away - which is exactly what the last person
        // to land here found when they typed its name.
        //
        // Both names come from the container's own environment, which the
        // session put there; naming the account here would be a second copy of
        // a decision that is made in one place.
        'a="$POLARIS_RUNAS"; h="$POLARIS_HOME";',
        'if [ -n "$h" ] && [ -d "$h" ]; then HOME="$h"; PATH="$h/.npm-global/bin:$PATH"; export HOME PATH; fi;',
        'if [ "$(id -u)" = 0 ] && [ -n "$a" ] && id "$a" >/dev/null 2>&1 && command -v su >/dev/null 2>&1; then',
        '  exec su -p "$a" -s /bin/sh;',
        "fi;",
        "exec /bin/sh"
    ].join(" ")
];

/**
 * One more shell in an agent session's container, beside the agent rather than
 * attached to it: the extra tabs of the session terminal. A terminal name the
 * container can use, the session's checkout as the working directory, and the
 * account the agent runs as, for the reasons given above ATTACH_TO_AGENT. A
 * bash where the image has one, for history and line editing.
 *
 * Where the container has tmux, the shell is kept in it, so a dropped
 * connection or a reload takes it up where it was; it ends when its tab is
 * closed or with the session (`lib/agents/session-shells.ts`, which names them
 * the same way). Its own tmux server, beside the agent's, set to stay out of the
 * way: no status line, no prefix key, no mouse and no alternate screen, so the
 * keys, the selection and the scrollback are the ones a plain shell has.
 */
function shellBeside(sessionId, shell) {
    const kept = /^[0-9a-f-]{8,64}$/i.test(sessionId) && Number.isInteger(shell) && shell >= 0;
    // Run by the account the shell belongs to; no single quote may appear in it.
    const keep = [
        'T="tmux -u -L polaris-shells";',
        `n=s${String(sessionId).slice(0, 8)}-${shell};`,
        'if $T has-session -t "=$n" 2>/dev/null; then',
        '  h=$($T display-message -p -t "=$n:" "#{history_size}" 2>/dev/null);',
        // What had scrolled off is printed again, then pushed up out of the way
        // of the screen tmux is about to draw.
        '  if [ "${h:-0}" -gt 0 ] 2>/dev/null; then',
        '    $T capture-pane -p -e -S - -E -1 -t "=$n:" 2>/dev/null; sleep 0.3;',
        '    r=$(stty size 2>/dev/null | cut -d" " -f1); [ "${r:-0}" -gt 0 ] 2>/dev/null || r=50;',
        '    i=0; while [ "$i" -lt "$r" ]; do echo; i=$((i+1)); done;',
        "  fi;",
        "fi;",
        "exec $T start-server \\; set-option -g status off \\; set-option -g prefix None \\;",
        "set-option -g mouse off \\; set-option -g history-limit 5000 \\; set-option -g escape-time 10 \\;",
        'set-option -g set-clipboard on \\; set-option -g set-titles on \\; set-option -g set-titles-string "#{pane_title}" \\;',
        'set-option -g terminal-overrides "*:smcup@:rmcup@" \\;',
        'new-session -A -s "$n" "env -u TMUX -u TMUX_PANE $POLARIS_SHELL_BIN"'
    ].join(" ");
    return [
        "/bin/sh",
        "-c",
        [
            '{ [ -z "$TERM" ] || [ "$TERM" = dumb ]; } && TERM=xterm-256color; export TERM;',
            'a="$POLARIS_RUNAS"; h="$POLARIS_HOME";',
            'if [ -n "$h" ] && [ -d "$h" ]; then HOME="$h"; PATH="$h/.npm-global/bin:$PATH"; export HOME PATH; fi;',
            // The checkout's path can name the home literally; the boot script
            // (session-commands.ts) reads it the same way.
            'w="$POLARIS_WORKDIR"; case "$w" in \'$HOME\'/*) w="$HOME/$(printf %s "$w" | cut -c7-)" ;; esac;',
            '[ -n "$w" ] && cd "$w" 2>/dev/null;',
            's=/bin/sh; command -v bash >/dev/null 2>&1 && s="$(command -v bash)";',
            'POLARIS_SHELL_BIN="$s"; export POLARIS_SHELL_BIN;',
            'k="";',
            ...(kept ? [`command -v tmux >/dev/null 2>&1 && k='${keep}';`] : []),
            'if [ "$(id -u)" = 0 ] && [ -n "$a" ] && id "$a" >/dev/null 2>&1 && command -v su >/dev/null 2>&1; then',
            '  [ -n "$k" ] && exec su -p "$a" -s /bin/sh -c "$k";',
            '  exec su -p "$a" -s "$s";',
            "fi;",
            '[ -n "$k" ] && exec /bin/sh -c "$k";',
            'exec "$s"'
        ].join(" ")
    ];
}

async function openContainerSession(ticket, ws, attachToAgent = false, command = null) {
    const client = new HostdClient();
    try {
        const cmd = command ?? (attachToAgent ? ATTACH_TO_AGENT : ["/bin/sh"]);
        const execId = await client.execCreate({ container: ticket.containerRef, cmd, tty: true });
        const stream = await client.execStart(execId);
        console.error(`polaris ws: terminal open for ${ticket.containerRef}`);
        return {
            stream,
            resize: (cols, rows) => client.execResize(execId, cols, rows).catch(() => undefined),
            close: () => stream.destroy()
        };
    } catch (error) {
        console.error(
            `polaris ws: exec failed for ${ticket.containerRef}:`,
            error?.message ?? error
        );
        ws.close(4002, "could not open terminal");
        return null;
    }
}

/**
 * An interactive exec on a container reached over its connection's own Docker
 * transport (a socket, a TLS-secured TCP engine, or SSH). The transport is
 * rebuilt from the target the redeem call resolved - the sidecar can decrypt
 * nothing itself - and the shell falls back to `sh` on an image without bash,
 * which is most of them.
 */
async function openDockerSession(ticket, ws, command = SHELL_IN_CONTAINER) {
    const target = ticket.docker;
    if (!target) {
        ws.close(4004, "connection unavailable");
        return null;
    }
    let driver;
    try {
        driver = new DockerDriver(streamRpc(dockerTransport(target)));
        // `exec` replaces the shell, so a failed one would end the session rather
        // than fall through - hence the test before it, not a `||`.
        const exec = await driver.attach(ticket.containerRef, command);
        console.error(`polaris ws: docker terminal open for ${ticket.containerRef}`);
        return {
            stream: exec.stream,
            resize: (cols, rows) => exec.resize(clampDim(cols, 80, 500), clampDim(rows, 24, 300)),
            close: () => {
                exec.close();
                void driver.dispose();
            }
        };
    } catch (error) {
        console.error(
            `polaris ws: docker exec failed for ${ticket.containerRef}:`,
            error?.message ?? error
        );
        void driver?.dispose();
        ws.close(4002, "could not open terminal");
        return null;
    }
}

/** A shell in a container: bash where the image has it, else sh. */
const SHELL_IN_CONTAINER = ["/bin/sh", "-c", "[ -x /bin/bash ] && exec /bin/bash; exec /bin/sh"];

function dockerTransport(target) {
    if (target.transport === "socket") return socketTransport(target.socketPath);
    if (target.transport === "tcp") {
        return tcpTransport({
            host: target.host,
            port: target.port,
            tls: target.tls,
            ca: target.ca,
            cert: target.cert,
            key: target.key
        });
    }
    return sshTransport({
        host: target.host,
        port: target.port,
        username: target.username,
        auth: target.auth,
        pinnedHostKey: target.pinnedHostKey
    });
}

/**
 * A shell on a registered server. The pinned host key travels with the ticket, so
 * the sidecar verifies the server exactly as the rest of Polaris does rather than
 * connecting blind - a terminal is the one place where trusting the wrong machine
 * means typing at it.
 */
async function openSshSession(ticket, ws) {
    const target = ticket.ssh;
    if (!target) {
        ws.close(4004, "server unavailable");
        return null;
    }
    let client;
    try {
        client = await openSshClient({
            host: target.host,
            port: target.port,
            username: target.username,
            auth: target.privateKey
                ? { method: "key", privateKey: target.privateKey, passphrase: target.passphrase }
                : { method: "password", password: target.password },
            // An empty array means "pinning required, nothing known", which the
            // client refuses. A host with no pinned key is a bug, and a terminal
            // is the last place to paper over it by trusting whatever answers.
            pinnedHostKey: target.hostKey ?? []
        });
        // Which of the two the ticket says, never what the client asked for: the
        // web app already refused a root ticket for a server that was never granted
        // sudo, and that decision is not one to re-take here on weaker information.
        const asRoot = ticket.mode === "ssh-root";
        // One program the web app named in the ticket (a virtual machine's
        // console), each word quoted, run as root: through sudo unless the login is root.
        const channel =
            ticket.mode === "host-command"
                ? await openCommandPty(client, ticket.argv ?? [], { root: target.username !== "root" })
                : asRoot
                  ? await openRootShell(client)
                  : await openShell(client);
        console.error(
            `polaris ws: ${asRoot ? "root shell" : "shell"} open on ${target.username}@${target.host}`
        );
        return {
            stream: channel,
            resize: (cols, rows) =>
                channel.setWindow(clampDim(rows, 24, 300), clampDim(cols, 80, 500), 0, 0),
            close: () => {
                channel.end();
                client.end();
            }
        };
    } catch (error) {
        // Signed in but no shell (sudo refused, channel limit): the connection
        // itself is still up, and nothing else would ever end it.
        try {
            client?.end();
        } catch {
            // Already gone.
        }
        console.error(`polaris ws: ssh failed for ${target.host}:`, error?.message ?? error);
        // The reason is a word the panel turns into a sentence, never the error
        // itself, which names addresses and internals. The upgrade has already
        // been accepted by now, so this close is the only thing the browser
        // learns - a bare close read as "disconnected" with nothing to act on.
        ws.close(4003, SSH_CLOSE_REASONS[classifySshFailure(error)]);
        return null;
    }
}

/** What a failed server shell closes with, by `classifySshFailure` kind. Read
 *  by the terminal panel, which owns the words; "could not open a shell on the
 *  server" is what this said for every kind before they were told apart. */
const SSH_CLOSE_REASONS = {
    unreachable: "server unreachable",
    identity: "server identity changed",
    login: "server refused the login",
    other: "could not open a shell on the server"
};

async function redeem(token) {
    // Redeem via the web app's internal loopback route: this process runs outside
    // the Next standalone bundle and cannot resolve @polaris/db to query Prisma.
    try {
        const res = await fetch(`http://127.0.0.1:${appPort}/api/deploy/terminal/redeem`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-internal-key": internalKey },
            body: JSON.stringify({ token })
        });
        if (!res.ok) return null;
        return await res.json();
    } catch {
        return null;
    }
}
