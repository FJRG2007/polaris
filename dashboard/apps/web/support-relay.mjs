/**
 * The sidecar's remote-support relay (docs/remote-support-plan.md, sections 5
 * and 6): the helped computer (`host`) and the person helping (`viewer`) each
 * dial `SUPPORT_SOCKET_PATH?role=host|viewer` with a one-shot ticket in
 * `Sec-WebSocket-Protocol`, and the relay joins the two sockets of one session.
 *
 * The path sits under `/api/deploy/ws`, the prefix the edge already sends to
 * this process on 443, so an existing install of either edition reaches it
 * after an ordinary update, with no new router, port or setting.
 *
 * Text frames are the relay's own JSON control messages (`@polaris/core`'s
 * support-protocol, checked here by hand since this file runs without the
 * build): hello, consent, signal, bye, ping. Binary frames are session frames:
 * a 16-byte header the relay reads only the version and channel of, and an
 * end-to-end encrypted payload it cannot read. Until the host has said Allow,
 * only handshake frames pass, so nothing of the screen can cross before the
 * person at it agreed.
 *
 * Every hop is bounded: frame sizes, frames per second per socket, bytes per
 * second per direction of a session, sessions per node and per account, a
 * deadline for the hello, for the second end to arrive, for an end that dropped
 * to dial again and for silence, and a slow reader drops video before it is cut
 * off.
 *
 * Both ends must reach the same node: the stream is far too heavy for the
 * loopback-and-notify path the terminal relay forwards across nodes with.
 */

export const SUPPORT_SOCKET_PATH = "/api/deploy/ws/support";

export const SUPPORT_LIMITS = Object.freeze({
    /** The largest binary frame (`SUPPORT_FRAME_BYTES`). */
    frameBytes: 256 * 1024,
    /** The largest text frame: a signal carries up to 64 KiB of base64. */
    textBytes: 80 * 1024,
    /** How long a socket has to say hello after it is let in. */
    helloMs: 10_000,
    /** How long the first end waits for the second (the code's lifetime). */
    pairMs: 10 * 60_000,
    /** A session with nothing from either end for this long is closed; both ends ping. */
    idleMs: 2 * 60_000,
    /** How long an end that lost its socket has to dial again before the session ends. */
    rejoinMs: 30_000,
    /** Frames a socket may send in a burst, refilled at `ratePerSecond`. */
    burst: 2_000,
    ratePerSecond: 1_000,
    /** Bytes per second each direction of a session may relay, refilled up to the burst. */
    bytesPerSecond: 2 * 1024 * 1024,
    burstBytes: 8 * 1024 * 1024,
    /** Above this much unsent to a reader, video, cursor and audio frames are dropped. */
    dropAboveBytes: 1024 * 1024,
    /** Above this much the reader is cut off rather than buffered without end. */
    bufferedBytes: 8 * 1024 * 1024,
    /** Sessions one node relays at once. */
    sessions: 32,
    /** Sessions one account holds on a node at once, on either end. */
    sessionsPerAccount: 3,
    /** Sockets let in but not yet in a session's slot, per node. */
    pending: 256
});

/** Close codes the relay uses, beside the WebSocket standard ones. */
export const SUPPORT_CLOSE = Object.freeze({
    unauthorized: 4001,
    replaced: 4002,
    protocol: 4003,
    flood: 4004,
    slow: 4005,
    ended: 4006,
    busy: 4007
});

const PROTOCOL_VERSION = 1;
const HEADER_BYTES = 16;
/** Channel ids (`SUPPORT_CHANNELS`); a test holds the two lists together. */
export const CHANNELS = Object.freeze({
    handshake: 0,
    video: 1,
    cursor: 2,
    input: 3,
    control: 4,
    clipboard: 5,
    file: 6,
    audio: 7,
    chat: 8
});
const KNOWN_CHANNELS = new Set(Object.values(CHANNELS));
const DROPPABLE = new Set([CHANNELS.video, CHANNELS.cursor, CHANNELS.audio]);

export const END_REASONS = Object.freeze([
    "stopped",
    "denied",
    "confirm_failed",
    "peer_left",
    "expired",
    "revoked",
    "flood",
    "slow",
    "busy",
    "protocol",
    "unauthorized",
    "disabled",
    "elsewhere",
    "shutdown"
]);
const REASONS = new Set(END_REASONS);
const MODES = new Set(["view", "control"]);
const ROLES = new Set(["host", "viewer"]);
const SIGNAL = /^[A-Za-z0-9+/=_-]{1,65536}$/;

/** A short reported string, or undefined: what an end says about itself. */
function label(value) {
    return typeof value === "string" && value.trim() ? value.trim().slice(0, 120) : undefined;
}

/**
 * @param {{
 *   app: (body: object) => Promise<any>,
 *   now?: () => number,
 *   log?: (line: string) => void
 * }} deps `app` is the web app's loopback route (`POST /api/deploy/remote-support`).
 */
export function createSupportRelay(deps) {
    const now = deps.now ?? Date.now;
    const log = deps.log ?? ((line) => console.error(line));

    /** Live sessions held here, by id. */
    const sessions = new Map();
    const connections = new Set();

    function newSession(id, at) {
        return {
            id,
            host: null,
            viewer: null,
            openedAt: at,
            lastAt: at,
            paired: false,
            pairedOnce: false,
            allowed: false,
            ended: false,
            users: { host: null, viewer: null },
            leftAt: { host: null, viewer: null },
            bytes: { host: 0, viewer: 0 },
            budget: {
                host: { tokens: SUPPORT_LIMITS.burstBytes, at },
                viewer: { tokens: SUPPORT_LIMITS.burstBytes, at }
            }
        };
    }

    function report(body) {
        void deps.app(body).catch(() => null);
    }

    function sendText(conn, frame) {
        if (!conn || conn.closed) return;
        if (conn.socket.bufferedAmount > SUPPORT_LIMITS.bufferedBytes) {
            endSession(conn.session, "slow");
            return;
        }
        conn.socket.send(JSON.stringify(frame));
    }

    function closeSocket(conn, code, reason) {
        if (conn.closed) return;
        conn.closed = true;
        connections.delete(conn);
        try {
            conn.socket.close(code, reason);
        } catch {
            // Already gone.
        }
    }

    /** End a session for both ends, once, and say so to the web app. */
    function endSession(session, reason, code = SUPPORT_CLOSE.ended) {
        if (!session || session.ended) return;
        session.ended = true;
        sessions.delete(session.id);
        for (const conn of [session.host, session.viewer]) {
            if (!conn || conn.closed) continue;
            try {
                if (conn.socket.bufferedAmount <= SUPPORT_LIMITS.bufferedBytes)
                    conn.socket.send(JSON.stringify({ type: "bye", reason }));
            } catch {
                // Closing anyway.
            }
            closeSocket(conn, code, reason);
        }
        report({
            op: "ended",
            sessionId: session.id,
            reason,
            bytesIn: session.bytes.host,
            bytesOut: session.bytes.viewer
        });
    }

    function peerOf(conn) {
        const session = conn.session;
        if (!session) return null;
        return conn.role === "host" ? session.viewer : session.host;
    }

    function allowFrame(conn) {
        const at = now();
        conn.tokens = Math.min(
            SUPPORT_LIMITS.burst,
            conn.tokens + ((at - conn.refilledAt) / 1000) * SUPPORT_LIMITS.ratePerSecond
        );
        conn.refilledAt = at;
        if (conn.tokens < 1) return false;
        conn.tokens -= 1;
        return true;
    }

    function spendBytes(session, role, length) {
        const budget = session.budget[role];
        const at = now();
        budget.tokens = Math.min(
            SUPPORT_LIMITS.burstBytes,
            budget.tokens + ((at - budget.at) / 1000) * SUPPORT_LIMITS.bytesPerSecond
        );
        budget.at = at;
        if (budget.tokens < length) return false;
        budget.tokens -= length;
        return true;
    }

    /** Both ends greeted: tell each about the other, once. */
    function pairIfReady(session) {
        if (session.paired || !session.host?.greeted || !session.viewer?.greeted) return;
        session.paired = true;
        session.pairedOnce = true;
        sendText(session.host, {
            type: "peer",
            state: "joined",
            name: session.viewer.name,
            os: session.viewer.os
        });
        sendText(session.viewer, {
            type: "peer",
            state: "joined",
            name: session.host.name,
            os: session.host.os
        });
        report({ op: "paired", sessionId: session.id, hostName: session.host.name ?? null });
    }

    function onText(conn, raw) {
        let frame;
        try {
            frame = JSON.parse(raw);
        } catch {
            frame = null;
        }
        if (!frame || typeof frame !== "object" || typeof frame.type !== "string") {
            endSession(conn.session, "protocol", SUPPORT_CLOSE.protocol);
            return;
        }
        const session = conn.session;
        if (frame.type === "hello") {
            if (frame.v !== PROTOCOL_VERSION) {
                endSession(session, "protocol", SUPPORT_CLOSE.protocol);
                return;
            }
            if (conn.greeted) return;
            conn.greeted = true;
            conn.name = label(frame.name);
            conn.os = label(frame.os);
            pairIfReady(session);
            return;
        }
        if (!conn.greeted) {
            endSession(session, "protocol", SUPPORT_CLOSE.protocol);
            return;
        }
        if (frame.type === "ping") {
            sendText(conn, { type: "pong" });
            return;
        }
        if (frame.type === "bye") {
            endSession(session, REASONS.has(frame.reason) ? frame.reason : "stopped");
            return;
        }
        if (frame.type === "consent") {
            // Only the person at the helped computer decides, and only once both are here.
            if (conn.role !== "host" || !session.paired || !MODES.has(frame.mode)) {
                endSession(session, "protocol", SUPPORT_CLOSE.protocol);
                return;
            }
            if (frame.decision === "allow") {
                session.allowed = true;
                sendText(session.viewer, { type: "consent", decision: "allow", mode: frame.mode });
                report({
                    op: "consent",
                    sessionId: session.id,
                    decision: "allow",
                    mode: frame.mode
                });
                return;
            }
            if (frame.decision === "deny") {
                sendText(session.viewer, { type: "consent", decision: "deny", mode: frame.mode });
                report({
                    op: "consent",
                    sessionId: session.id,
                    decision: "deny",
                    mode: frame.mode
                });
                endSession(session, "denied");
                return;
            }
            endSession(session, "protocol", SUPPORT_CLOSE.protocol);
            return;
        }
        if (frame.type === "signal") {
            if (typeof frame.data !== "string" || !SIGNAL.test(frame.data)) {
                endSession(session, "protocol", SUPPORT_CLOSE.protocol);
                return;
            }
            if (session.paired) sendText(peerOf(conn), { type: "signal", data: frame.data });
            return;
        }
        endSession(session, "protocol", SUPPORT_CLOSE.protocol);
    }

    function onBinary(conn, data) {
        const session = conn.session;
        if (
            !conn.greeted ||
            data.length < HEADER_BYTES ||
            data[0] !== PROTOCOL_VERSION ||
            !KNOWN_CHANNELS.has(data[1])
        ) {
            endSession(session, "protocol", SUPPORT_CLOSE.protocol);
            return;
        }
        const channel = data[1];
        // Nowhere to go yet: the peer has not arrived, or the host has not said Allow.
        if (!session.paired) return;
        if (!session.allowed && channel !== CHANNELS.handshake) return;
        const peer = peerOf(conn);
        if (!peer || peer.closed) return;
        const droppable = DROPPABLE.has(channel);
        if (!spendBytes(session, conn.role, data.length)) {
            if (droppable) return;
            endSession(session, "flood", SUPPORT_CLOSE.flood);
            return;
        }
        const buffered = peer.socket.bufferedAmount;
        if (buffered > SUPPORT_LIMITS.bufferedBytes) {
            endSession(session, "slow", SUPPORT_CLOSE.slow);
            return;
        }
        if (droppable && buffered > SUPPORT_LIMITS.dropAboveBytes) return;
        session.bytes[conn.role] += data.length;
        peer.socket.send(data, { binary: true });
    }

    /** Count the sessions on this node that `userId` is on, either end. */
    function sessionsOf(userId) {
        let count = 0;
        for (const session of sessions.values())
            if (session.users.host === userId || session.users.viewer === userId) count += 1;
        return count;
    }

    /** Put an admitted socket in its session's slot, or refuse it. */
    function seat(conn, admission) {
        let session = sessions.get(admission.sessionId);
        if (!session) {
            if (sessions.size >= SUPPORT_LIMITS.sessions) return "busy";
            if (sessionsOf(admission.userId) >= SUPPORT_LIMITS.sessionsPerAccount) return "busy";
            session = newSession(admission.sessionId, now());
            sessions.set(session.id, session);
        }
        const older = session[admission.role];
        if (older && older !== conn) {
            // The same end dialing again (a network change): the new socket wins and the
            // session goes on. Pairing and the host's Allow are both asked for again, so
            // nothing but a fresh handshake crosses until the host agrees once more.
            older.session = null;
            closeSocket(older, SUPPORT_CLOSE.replaced, "replaced");
            session.paired = false;
            session.allowed = false;
        }
        session[admission.role] = conn;
        session.users[admission.role] = admission.userId;
        session.leftAt[admission.role] = null;
        conn.session = session;
        session.lastAt = now();
        return null;
    }

    /**
     * Take a socket once upgraded. `role` and `token` are the upgrade request's;
     * nothing the socket sends is read before its ticket is checked.
     */
    function accept(socket, { role, token }) {
        const at = now();
        const conn = {
            socket,
            role,
            userId: null,
            session: null,
            greeted: false,
            openedAt: at,
            tokens: SUPPORT_LIMITS.burst,
            refilledAt: at,
            closed: false,
            name: undefined,
            os: undefined
        };
        const pending = [];
        let ready = false;

        const handle = (data, isBinary) => {
            if (conn.closed || !conn.session) return;
            if (!allowFrame(conn)) {
                endSession(conn.session, "flood", SUPPORT_CLOSE.flood);
                return;
            }
            conn.session.lastAt = now();
            if (isBinary) {
                if (data.length > SUPPORT_LIMITS.frameBytes)
                    endSession(conn.session, "protocol", 1009);
                else onBinary(conn, data);
                return;
            }
            if (data.length > SUPPORT_LIMITS.textBytes) {
                endSession(conn.session, "protocol", 1009);
                return;
            }
            onText(conn, data.toString("utf8"));
        };

        let waiting = 0;
        for (const other of connections) if (!other.session) waiting += 1;
        if (!ROLES.has(role) || !token) {
            closeSocket(conn, SUPPORT_CLOSE.unauthorized, "unauthorized");
        } else if (waiting >= SUPPORT_LIMITS.pending) {
            closeSocket(conn, SUPPORT_CLOSE.busy, "busy");
        } else {
            connections.add(conn);
            void (async () => {
                const admission = await deps.app({ op: "admit", token, role }).catch(() => null);
                if (conn.closed) return;
                const valid =
                    admission &&
                    typeof admission.sessionId === "string" &&
                    typeof admission.userId === "string" &&
                    admission.role === role;
                if (!valid) {
                    closeSocket(conn, SUPPORT_CLOSE.unauthorized, "unauthorized");
                    return;
                }
                conn.userId = admission.userId;
                const refused = seat(conn, admission);
                if (refused) {
                    closeSocket(conn, SUPPORT_CLOSE.busy, refused);
                    return;
                }
                ready = true;
                sendText(conn, { type: "ready", session: admission.sessionId, role });
                for (const [data, isBinary] of pending.splice(0)) handle(data, isBinary);
            })().catch((caught) =>
                log(`polaris ws: support admission failed - ${caught?.message ?? caught}`)
            );
        }

        return {
            message: (data, isBinary) => {
                if (conn.closed) return;
                if (ready) handle(data, isBinary);
                else if (pending.length < 4 && data.length <= SUPPORT_LIMITS.textBytes)
                    pending.push([data, isBinary]);
                else closeSocket(conn, SUPPORT_CLOSE.flood, "too many frames");
            },
            close: () => {
                const session = conn.session;
                conn.closed = true;
                connections.delete(conn);
                if (!session || session[conn.role] !== conn) return;
                // The end has `rejoinMs` to dial again (a network change); pairing and the
                // host's Allow are asked for again when it does, and the sweep ends the
                // session for the other end when it does not.
                session[conn.role] = null;
                session.paired = false;
                session.allowed = false;
                session.leftAt[conn.role] = now();
                const peer = conn.role === "host" ? session.viewer : session.host;
                if (peer?.greeted) sendText(peer, { type: "peer", state: "left" });
            }
        };
    }

    /** Close what has outlived its deadline. The caller runs this on a timer. */
    function sweep() {
        const at = now();
        for (const conn of connections) {
            if (conn.session && !conn.greeted && at - conn.openedAt > SUPPORT_LIMITS.helloMs)
                endSession(conn.session, "protocol", SUPPORT_CLOSE.protocol);
        }
        for (const session of [...sessions.values()]) {
            const gone = [session.leftAt.host, session.leftAt.viewer].some(
                (left) => left !== null && at - left > SUPPORT_LIMITS.rejoinMs
            );
            if (gone) endSession(session, "peer_left");
            else if (!session.pairedOnce && at - session.openedAt > SUPPORT_LIMITS.pairMs)
                endSession(session, "expired");
            else if (at - session.lastAt > SUPPORT_LIMITS.idleMs) endSession(session, "expired");
        }
    }

    /**
     * Ask the web app which held sessions have ended (stopped from a screen, the
     * switch turned off, an account banned) and close them; report the bytes of
     * the rest. The caller runs this once a minute.
     */
    async function checkStanding() {
        const held = [...sessions.values()];
        if (held.length === 0) return;
        for (const session of held)
            if (session.paired)
                report({
                    op: "alive",
                    sessionId: session.id,
                    bytesIn: session.bytes.host,
                    bytesOut: session.bytes.viewer
                });
        const answer = await deps
            .app({
                op: "standing",
                sessions: held.map((session) => ({
                    sessionId: session.id,
                    userIds: [
                        ...new Set(
                            [session.users.host, session.users.viewer].filter(
                                (id) => typeof id === "string"
                            )
                        )
                    ]
                }))
            })
            .catch(() => null);
        const ended = Array.isArray(answer?.ended) ? answer.ended : [];
        for (const id of ended) {
            const session = typeof id === "string" ? sessions.get(id) : null;
            if (session) endSession(session, "revoked", SUPPORT_CLOSE.unauthorized);
        }
    }

    /** Close every session an ended account is on, when the web app says so at the ban. */
    function endUser(userId) {
        let ended = 0;
        for (const session of [...sessions.values()]) {
            if (session.users.host !== userId && session.users.viewer !== userId) continue;
            endSession(session, "revoked", SUPPORT_CLOSE.unauthorized);
            ended += 1;
        }
        return ended;
    }

    /** Close every socket, for a shutdown. */
    function endAll() {
        for (const session of [...sessions.values()]) endSession(session, "shutdown", 1001);
        for (const conn of [...connections]) closeSocket(conn, 1001, "going away");
    }

    return {
        accept,
        sweep,
        checkStanding,
        endUser,
        endAll,
        holds: (sessionId) => sessions.has(sessionId),
        get size() {
            return sessions.size;
        }
    };
}
