/**
 * Long-lived server shells.
 *
 * A server terminal used to be one SSH channel per WebSocket: closing the tab,
 * reloading, or a dropped connection ended the shell and whatever was running in
 * it. Here this process owns the channel instead, and a socket only attaches to
 * it - the "reconnecting PTY" technique Coder's agent uses (a server-held PTY
 * keyed by an id, ended after a period detached). It runs in a container of its
 * own (`shell-host-service.mjs`) that an update does not recreate, so an update
 * neither drops the socket nor ends the command; the dashboard's sidecar holds
 * the same registry as the fallback where that container is missing.
 *
 * It is chosen over a tmux/screen session on the server because it needs
 * nothing installed there: a registered server is any machine with SSH.
 *
 * What a returning viewer is sent is the screen itself, not the bytes that drew
 * it: every session feeds a headless xterm at the PTY's size, and attaching
 * serializes that terminal - scrollback, colors, cursor, alternate screen - the
 * way VS Code's pty host revives a terminal (`@xterm/headless` with
 * `@xterm/addon-serialize`). Raw bytes replayed into a terminal of another size
 * came out garbled, and a replayed device query was answered into the shell.
 *
 * Every session has a designed end: its shell exiting, an explicit close, or
 * being left detached for longer than the idle limit. The limit counts from
 * when the last viewer left, not from the last output, so a job printing away in
 * a tab nobody returns to still ends. A user can hold at most
 * `cap` of them. Every lookup is scoped by the user who opened the session, so
 * one user never lists, attaches to, renames or closes another's.
 *
 * Pure apart from the streams it is handed, so the lifecycle is unit-tested.
 */

import xterm from "@xterm/headless";
import serialize from "@xterm/addon-serialize";
import { randomUUID, timingSafeEqual } from "node:crypto";

/** Defaults used when the environment says nothing - an existing install never
 *  gets new variables, so these are the values that actually run. */
export const DEFAULT_SESSION_CAP = 10;
export const DEFAULT_IDLE_MINUTES = 60;
export const DEFAULT_SCROLLBACK_BYTES = 256 * 1024;
/** Lines of scrollback kept per session, as many as the browser keeps. */
export const DEFAULT_SCROLLBACK_LINES = 5000;
/** A PTY's size until its viewer says otherwise. */
const INITIAL_SIZE = { cols: 80, rows: 24 };
/** Output waiting to be drawn into the headless screen past which the shell is
 *  paused, and below which it goes on: xterm queues it without a limit. */
const DRAW_HIGH = 4 * 1024 * 1024;
const DRAW_LOW = 512 * 1024;
export const MAX_NAME_LENGTH = 60;

/**
 * Output waiting for a viewer that is not reading it. Past the high mark the
 * shell's stream is paused, so a command printing without end is held in the
 * shell rather than in this process; it resumes once the socket has drained to
 * half of it. A single write that leaves more than the ceiling queued ends the
 * socket instead (VULN-0042).
 */
export const OUTPUT_HIGH_WATER = 1024 * 1024;
export const OUTPUT_MAX_QUEUED = 16 * 1024 * 1024;

/** Close code for a terminal whose account was ended (banned, signed out by an
 *  administrator, deleted) while it was open. */
export const ACCOUNT_ENDED = 4003;

/**
 * Send one chunk of a shell's output to a socket, pacing the shell to the
 * socket: `stream` is paused while the socket is behind and resumed when it
 * catches up. Works on any socket with `send(data, callback)`,
 * `bufferedAmount` and `readyState`, and any stream with `pause`/`resume`.
 */
export function sendPaced(ws, stream, chunk, held = () => false) {
    if (ws.readyState !== ws.OPEN) return;
    ws.send(chunk, () => {
        if (stream?.isPaused?.() && !held() && ws.bufferedAmount < OUTPUT_HIGH_WATER / 2) stream.resume();
    });
    if (ws.bufferedAmount > OUTPUT_MAX_QUEUED) {
        ws.close(1013, "terminal output not read");
        return;
    }
    if (ws.bufferedAmount > OUTPUT_HIGH_WATER) stream?.pause?.();
}

/**
 * The viewer's half of the pacing. `sendPaced` keeps up with the socket, but a
 * browser takes everything the socket hands it and queues what xterm has not
 * drawn yet without a limit - an agent redrawing its whole screen, or a tab the
 * browser throttled in the background, builds a backlog that has to be parsed
 * before anything typed shows. So the panel says `{ flow: "pause" }` past a
 * high mark of undrawn output and `{ flow: "resume" }` once it has drawn it,
 * and while it is paused the shell's stream stays paused too, whatever the
 * socket says. `held` is what `sendPaced` asks before it resumes.
 */
export function viewerFlow(ws, stream) {
    let held = false;
    return {
        held: () => held,
        /** Apply a control frame; true when it was a flow frame. */
        control(msg) {
            if (msg?.flow !== "pause" && msg?.flow !== "resume") return false;
            held = msg.flow === "pause";
            if (held) stream?.pause?.();
            else if (stream?.isPaused?.() && ws.bufferedAmount < OUTPUT_HIGH_WATER / 2) stream.resume();
            return true;
        }
    };
}

/** A positive integer from the environment, or the fallback. */
export function positiveInt(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

/** A session name as stored: trimmed, control characters dropped, bounded.
 *  Empty means "use the default name", which the client numbers. */
export function cleanName(value) {
    if (typeof value !== "string") return null;
    const name = value
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim()
        .slice(0, MAX_NAME_LENGTH);
    return name || null;
}

/**
 * @param {{ cap?: number, idleMs?: number, scrollbackBytes?: number, now?: () => number }} [options]
 * `scrollbackBytes` is the older byte budget; a smaller one than the default
 * keeps proportionally fewer lines.
 */
export function createSessionRegistry(options = {}) {
    const cap = options.cap ?? DEFAULT_SESSION_CAP;
    const idleMs = options.idleMs ?? DEFAULT_IDLE_MINUTES * 60_000;
    const scrollback = Math.max(
        100,
        Math.round(
            ((options.scrollbackBytes ?? DEFAULT_SCROLLBACK_BYTES) / DEFAULT_SCROLLBACK_BYTES) *
                DEFAULT_SCROLLBACK_LINES
        )
    );
    const now = options.now ?? Date.now;
    /** @type {Map<string, any>} */
    const sessions = new Map();
    /** Next default number per user and server, so "Shell 3" stays "Shell 3"
     *  after "Shell 2" is closed. */
    const counters = new Map();

    const countFor = (userId) => {
        let n = 0;
        for (const s of sessions.values()) if (s.userId === userId) n += 1;
        return n;
    };

    /** Draw output into the session's screen, pausing a shell that prints
     *  faster than it can be drawn. */
    function draw(session, chunk) {
        session.undrawn += chunk.length;
        if (session.undrawn > DRAW_HIGH) session.stream.pause?.();
        session.screen.write(chunk, () => {
            const before = session.undrawn;
            session.undrawn -= chunk.length;
            if (before >= DRAW_LOW && session.undrawn < DRAW_LOW && !session.sink?.held?.()) {
                if (session.stream.isPaused?.()) session.stream.resume();
            }
        });
    }

    function end(session, code = 1000, reason = "") {
        if (!sessions.delete(session.id)) return;
        const sink = session.sink;
        session.sink = null;
        try {
            session.close();
        } catch {
            // Already gone; ending it is what was asked for either way.
        }
        session.screen.dispose();
        sink?.close(code, reason);
    }

    return {
        cap,
        idleMs,

        /** How many sessions this user holds, on every server. */
        count(userId) {
            return countFor(userId);
        },

        /** Whether this user may open another session, under the cap the web
         *  app sent with the ticket or, from an older one, the default. */
        canOpen(userId, limit) {
            const ceiling = Number.isInteger(limit) && limit >= 1 ? limit : cap;
            return countFor(userId) < ceiling;
        },

        /**
         * Register a freshly opened shell. `stream` emits data/close/error;
         * `close` tears the channel down; `resize` forwards a window change.
         */
        add({ userId, hostId, mode, stream, resize, close }) {
            const counterKey = `${userId}\u0000${hostId}`;
            const number = (counters.get(counterKey) ?? 0) + 1;
            counters.set(counterKey, number);
            const screen = new xterm.Terminal({ ...INITIAL_SIZE, scrollback, allowProposedApi: true });
            const serializer = new serialize.SerializeAddon();
            screen.loadAddon(serializer);
            const session = {
                id: randomUUID(),
                userId,
                hostId,
                mode,
                number,
                name: null,
                createdAt: now(),
                lastActiveAt: now(),
                // Detached from birth until the opening socket attaches.
                detachedAt: now(),
                screen,
                serializer,
                undrawn: 0,
                /** Output held back while a viewer's snapshot is being taken. */
                queue: null,
                sink: null,
                stream,
                resize,
                close
            };
            sessions.set(session.id, session);
            stream.on("data", (chunk) => {
                draw(session, chunk);
                session.lastActiveAt = now();
                if (session.queue) session.queue.push(chunk);
                else session.sink?.send(chunk);
            });
            stream.on("close", () => end(session));
            stream.on("error", () => end(session));
            return session;
        },

        /** A session this user opened on this server in this mode, or null -
         *  the same null for "gone" and "somebody else's". */
        find(userId, hostId, mode, id) {
            const session = sessions.get(id);
            if (!session || session.userId !== userId) return null;
            if (session.hostId !== hostId || session.mode !== mode) return null;
            return session;
        },

        /**
         * Attach a viewer. One viewer at a time: a second attach takes the
         * session over, and the first is told so rather than left typing into a
         * shell somebody else is now driving. `replay` is handed the screen as
         * text to write into a terminal of `size`, once everything already
         * printed is drawn; what is printed meanwhile follows it.
         */
        attach(session, sink, replay) {
            const previous = session.sink;
            session.sink = sink;
            const queue = [];
            session.queue = queue;
            session.detachedAt = null;
            session.lastActiveAt = now();
            previous?.close(4007, "session opened elsewhere");
            session.screen.write("", () => {
                // Taken over, or gone, while the screen was drawing.
                if (session.sink !== sink || session.queue !== queue) return;
                session.queue = null;
                const { cols, rows } = session.screen;
                replay?.(session.serializer.serialize(), { cols, rows });
                for (const chunk of queue) sink.send(chunk);
            });
        },

        /** The viewer's window changed: the PTY and the kept screen follow. */
        resize(session, cols, rows) {
            if (!Number.isInteger(cols) || !Number.isInteger(rows)) return;
            const width = Math.min(Math.max(cols, 2), 500);
            const height = Math.min(Math.max(rows, 1), 300);
            session.screen.resize(width, height);
            session.resize(width, height);
        },

        /** The viewer cleared its screen: so is what a return would replay. */
        clear(session) {
            session.screen.write("", () => session.screen.clear());
        },

        /** The viewer went away; the shell keeps running. */
        detach(session, sink) {
            if (session.sink !== sink) return;
            session.sink = null;
            session.queue = null;
            session.detachedAt = now();
            // Paused for a slow viewer, it would never resume: with nobody
            // watching, the output goes to the bounded scrollback.
            if (session.stream?.isPaused?.()) session.stream.resume();
        },

        input(session, data) {
            session.lastActiveAt = now();
            session.stream.write(data);
        },

        /** This user's sessions on one server, oldest first. */
        list(userId, hostId) {
            return [...sessions.values()]
                .filter((s) => s.userId === userId && s.hostId === hostId)
                .sort((a, b) => a.createdAt - b.createdAt || a.number - b.number)
                .map((s) => ({
                    id: s.id,
                    name: s.name,
                    number: s.number,
                    mode: s.mode,
                    createdAt: new Date(s.createdAt).toISOString(),
                    lastActiveAt: new Date(s.lastActiveAt).toISOString(),
                    attached: Boolean(s.sink)
                }));
        },

        rename(userId, hostId, id, name) {
            const session = sessions.get(id);
            if (!session || session.userId !== userId || session.hostId !== hostId) return false;
            session.name = cleanName(name);
            return true;
        },

        /** Explicit close by its owner. */
        close(userId, hostId, id) {
            const session = sessions.get(id);
            if (!session || session.userId !== userId || session.hostId !== hostId) return false;
            end(session, 4006, "session ended");
            return true;
        },

        /** End every session this account holds, on every server - its
         *  account was ended while they were open (VULN-0038). */
        endUser(userId) {
            let ended = 0;
            for (const session of [...sessions.values()]) {
                if (session.userId !== userId) continue;
                end(session, ACCOUNT_ENDED, "account ended");
                ended += 1;
            }
            return ended;
        },

        /** Every account holding a session, for the periodic standing check. */
        /** Ends every session - the process is stopping. */
        endAll(code = 1001, reason = "session ended") {
            const all = [...sessions.values()];
            for (const session of all) end(session, code, reason);
            return all.length;
        },

        userIds() {
            return [...new Set([...sessions.values()].map((s) => s.userId))];
        },

        /** End every session left detached past the idle limit. */
        sweep() {
            let ended = 0;
            const cutoff = now() - idleMs;
            for (const session of [...sessions.values()]) {
                if (!session.sink && session.detachedAt !== null && session.detachedAt <= cutoff) {
                    end(session);
                    ended += 1;
                }
            }
            return ended;
        },

        size() {
            return sessions.size;
        }
    };
}

/** Constant-time comparison of two secrets. */
export function safeEqual(a, b) {
    const ab = Buffer.from(a);
    const bb = Buffer.from(b);
    return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * A server shell that outlives the socket. The ticket names the session to
 * return to in `containerRef` (empty for a new one); it is only found if the
 * same user opened it on the same server in the same mode, so a foreign or
 * finished id reads the same: ended. A new one is refused past the user's cap.
 *
 * The first text frame tells the panel which session it is on, then the screen
 * is replayed - after a `{ restore }` frame with its size when the panel asked
 * for one (`restore`) - then the live stream follows.
 *
 * @param {ReturnType<typeof createSessionRegistry>} sessions
 * @param {(ticket: any, ws: any) => Promise<any>} openSshSession
 * @param {{ restore?: boolean }} [options]
 */
export async function attachServerShell(sessions, openSshSession, ticket, ws, options = {}) {
    let session = ticket.containerRef
        ? sessions.find(ticket.userId, ticket.targetId, ticket.mode, ticket.containerRef)
        : null;
    if (ticket.containerRef && !session) {
        ws.close(4006, "session ended");
        return;
    }
    if (!session) {
        if (!sessions.canOpen(ticket.userId, ticket.sessionCap)) {
            ws.close(4005, "session limit reached");
            return;
        }
        const opened = await openSshSession(ticket, ws);
        if (!opened) return;
        // The socket may have gone while the server was dialled; the cap is
        // checked again because another tab may have opened one meanwhile.
        // The browser left while the shell was opening: end it now, or it
        // would sit detached, unseen and counted against the cap, until the
        // idle limit.
        if (ws.readyState !== ws.OPEN) {
            opened.close();
            return;
        }
        if (!sessions.canOpen(ticket.userId, ticket.sessionCap)) {
            opened.close();
            ws.close(4005, "session limit reached");
            return;
        }
        session = sessions.add({
            userId: ticket.userId,
            hostId: ticket.targetId,
            mode: ticket.mode,
            ...opened
        });
    }

    const flow = viewerFlow(ws, session.stream);
    const sink = {
        send: (chunk) => sendPaced(ws, session.stream, chunk, flow.held),
        close: (code, reason) => ws.close(code, reason),
        held: flow.held
    };
    ws.send(JSON.stringify({ session: { id: session.id, number: session.number } }));
    sessions.attach(session, sink, (screen, size) => {
        if (ws.readyState !== ws.OPEN) return;
        if (options.restore) ws.send(JSON.stringify({ restore: size }));
        // As bytes, like all output: text frames are control messages.
        if (screen || options.restore) ws.send(Buffer.from(screen));
    });

    ws.on("message", (data, isBinary) => {
        if (!isBinary) {
            try {
                const msg = JSON.parse(data.toString());
                if (msg && msg.resize) {
                    sessions.resize(session, msg.resize.cols, msg.resize.rows);
                    return;
                }
                if (msg && msg.ping) return;
                if (msg && msg.clear === true) return sessions.clear(session);
                if (flow.control(msg)) return;
                // A control this build does not know - a newer panel talking to
                // a shell host still holding sessions - is never typed.
                if (msg && typeof msg === "object") return;
            } catch {
                // Not JSON: input bytes.
            }
        }
        sessions.input(session, data);
    });
    ws.on("close", () => sessions.detach(session, sink));
}

/**
 * The web app's loopback calls on a user's sessions, answered as a status and a
 * body. Gated by the shared secret; the user and server always come from the
 * web app, which has already checked the caller may use a shell there.
 *
 * @param {ReturnType<typeof createSessionRegistry>} sessions
 * @param {string} internalKey
 * `endUser` ends an account's terminals of every kind; without it, only the
 * server shells this registry holds.
 *
 * @param {{ method?: string, url: URL, key: string, readBody: () => Promise<string> }} request
 * @param {{ endUser?: (userId: string) => number }} [hooks]
 */
export async function sessionsRequest(sessions, internalKey, request, hooks = {}) {
    const { method, url, key } = request;
    if (url.pathname !== "/internal/terminal-sessions") {
        return { status: 404, body: { error: "not found" } };
    }
    if (!internalKey || !safeEqual(key, internalKey)) {
        return { status: 403, body: { error: "forbidden" } };
    }
    if (method === "GET") {
        const userId = url.searchParams.get("userId") ?? "";
        const hostId = url.searchParams.get("hostId") ?? "";
        if (!userId || !hostId)
            return { status: 400, body: { error: "userId and hostId required" } };
        return {
            status: 200,
            body: {
                sessions: sessions.list(userId, hostId),
                used: sessions.count(userId),
                cap: sessions.cap,
                idleMinutes: Math.round(sessions.idleMs / 60_000)
            }
        };
    }
    if (method !== "POST") return { status: 405, body: { error: "method not allowed" } };
    let body;
    try {
        body = JSON.parse(await request.readBody());
    } catch {
        return { status: 400, body: { error: "invalid body" } };
    }
    const userId = typeof body?.userId === "string" ? body.userId : "";
    if (body?.action === "end-user") {
        if (!userId) return { status: 400, body: { error: "userId required" } };
        const ended = (hooks.endUser ?? ((id) => sessions.endUser(id)))(userId);
        return { status: 200, body: { ok: true, ended } };
    }
    const hostId = typeof body?.hostId === "string" ? body.hostId : "";
    const id = typeof body?.id === "string" ? body.id : "";
    if (!userId || !hostId || !id) {
        return { status: 400, body: { error: "userId, hostId and id required" } };
    }
    const ok =
        body.action === "rename"
            ? sessions.rename(userId, hostId, id, body.name)
            : body.action === "close"
              ? sessions.close(userId, hostId, id)
              : null;
    if (ok === null) return { status: 400, body: { error: "unknown action" } };
    return { status: ok ? 200 : 404, body: { ok } };
}

/**
 * An HTTP request's body as text, refused past `limit` bytes.
 * @param {import("node:http").IncomingMessage} req
 * @param {number} [limit]
 * @returns {Promise<string>}
 */
export function readBody(req, limit = 16 * 1024) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const parts = [];
        req.on("data", (chunk) => {
            size += chunk.length;
            if (size > limit) {
                reject(new Error("body too large"));
                req.destroy();
                return;
            }
            parts.push(chunk);
        });
        req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
        req.on("error", reject);
    });
}

/**
 * Which of `userIds` the dashboard has ended (banned, or every session
 * revoked), asked of its standing route. Any failure answers none: the
 * dashboard is restarting or busy, and the caller asks again on its next tick.
 * @param {{ base: string, internalKey: string, userIds: string[], fetchImpl?: typeof fetch }} options
 * @returns {Promise<string[]>}
 */
export async function endedAccounts({ base, internalKey, userIds, fetchImpl = fetch }) {
    if (userIds.length === 0) return [];
    try {
        const res = await fetchImpl(`${base}/api/deploy/terminal/standing`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-internal-key": internalKey },
            body: JSON.stringify({ userIds }),
            signal: AbortSignal.timeout(10_000)
        });
        if (!res.ok) return [];
        const body = await res.json();
        return Array.isArray(body?.ended) ? body.ended.filter((id) => typeof id === "string") : [];
    } catch {
        return [];
    }
}
