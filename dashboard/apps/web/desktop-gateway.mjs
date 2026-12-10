/**
 * Remote desktops gateway: the browser's RDP and VNC sessions, carried over a
 * WebSocket to a computer this Polaris can reach (docs/remote-desktops.md).
 *
 * It runs in two places. The full edition starts it as a service of its own
 * (desktop-gateway-service.mjs) that is not recreated when the dashboard
 * updates, so an open session survives the Update button; the edge sends
 * `/api/deploy/ws/desktop` there first. The deploy WebSocket sidecar
 * (ws-server.mjs), which every edition starts, carries the same code as the
 * fallback: while that service is missing or unhealthy, and on the limited
 * edition, the edge's `/api/deploy/ws` router reaches it instead.
 *
 * It is never an open proxy. The browser names nothing: the computer, its
 * address and port come from a ticket the dashboard signed for one person and
 * one session (`remote-desktops-host.ts` mints it), valid for a minute and
 * spent on first use. A destination the browser writes into its own request is
 * ignored. Loopback, link-local and multicast addresses are refused even when
 * a ticket names them, so a ticket can never reach this box's own services.
 *
 * RDP uses the RDCleanPath protocol IronRDP's web client speaks (the same one
 * Devolutions Gateway implements): the client sends one DER-encoded request
 * with its X.224 connection request and the ticket; the gateway opens TCP,
 * forwards the X.224 exchange, does the TLS handshake with the computer itself
 * and answers with the X.224 response and the computer's certificate chain;
 * after that the WebSocket carries the TLS session's plaintext both ways and
 * the client runs CredSSP against the key in that chain. VNC is a plain byte
 * relay (what websockify does for noVNC), the ticket offered as the
 * WebSocket subprotocol.
 *
 * A computer this box cannot dial directly is reached through a network path
 * (docs/remote-desktops.md, "Network paths"): today an SSH jump host, the same
 * `direct-tcpip` channel `ssh -J` opens. The ticket names only the path's id;
 * its sign-in is asked of the dashboard by session (`fetchVia`), so it never
 * travels through the browser.
 *
 * Every way a session can fail to reach its desktop is reported with a reason
 * (`dialVerdict`, the same table as the app's `model/reach.ts`, held together by
 * a test), and a live session is reported alive once a minute, so the
 * connection log never keeps a row open that nobody closed.
 */

import net from "node:net";
import { lookup } from "node:dns/promises";
import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openTunnel, TunnelError } from "@polaris/ssh";
import { CONNECT_TIMEOUT_MS, MAX_REQUEST_BYTES, RELAY_HIGH_WATER, RELAY_LOW_WATER, decodeRequest, encodeError, encodeResponse, pduLength, handshakeAlert, handshakeStatus, rdpHandshakeRetrying, wsaCode } from "./rdcleanpath.mjs";

// The codec moved to rdcleanpath.mjs; these stay importable from here.
export { RDCLEANPATH_VERSION, RELAY_HIGH_WATER, RELAY_LOW_WATER, decodeRequest, encodeError, encodeResponse, pduLength } from "./rdcleanpath.mjs";

export const DESKTOP_RDP_PATH = "/api/deploy/ws/desktop/rdp";
export const DESKTOP_VNC_PATH = "/api/deploy/ws/desktop/vnc";

/** The longest a ticket may be valid for, whatever it says. */
const MAX_TICKET_MS = 120_000;
/** How often a live session is reported alive; the log closes one silent for three. */
export const ALIVE_MS = 60_000;

export const DESKTOP_CLOSE = {
    ticket: 4001,
    unreachable: 4004,
    tls: 4005,
    protocol: 4002
};

// ---------------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------------

/**
 * The key tickets are signed with, derived from the instance's auth secret.
 * Null without one: a key from an empty secret is one anybody could sign with,
 * so then no ticket verifies at all.
 */
export function ticketKey(secret) {
    if (!secret) return null;
    return createHmac("sha256", String(secret)).update("polaris remote-desktop ticket v1").digest();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOST = /^[A-Za-z0-9.:\-[\]%]{1,253}$/;

/**
 * The ticket's claims when its signature holds, it has not expired and it is
 * well formed; null otherwise. Pure.
 *
 * `key` may be one key or a list of them: the sidecar accepts a ticket signed
 * with the auth secret's key or with the key on the shared volume, since which
 * one the dashboard signs with depends on whether that volume is mounted.
 */
export function verifyTicket(token, key, now = Date.now()) {
    const keys = [].concat(key).filter(Boolean);
    if (keys.length === 0 || typeof token !== "string" || token.length > 2048) return null;
    const dot = token.indexOf(".");
    if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;
    const body = token.slice(0, dot);
    const mac = Buffer.from(token.slice(dot + 1), "base64url");
    // Every key is tried, so the time taken does not say which one matched.
    const matched = keys
        .map((each) => createHmac("sha256", each).update(body).digest())
        .map((expected) => mac.length === expected.length && timingSafeEqual(mac, expected));
    if (!matched.includes(true)) return null;
    let claims;
    try {
        claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    } catch {
        return null;
    }
    if (!claims || claims.v !== 1) return null;
    if (typeof claims.sid !== "string" || !UUID.test(claims.sid)) return null;
    if (typeof claims.uid !== "string" || claims.uid.length === 0 || claims.uid.length > 64) return null;
    if (typeof claims.cid !== "string" || !UUID.test(claims.cid)) return null;
    if (claims.proto !== "rdp" && claims.proto !== "vnc") return null;
    if (typeof claims.host !== "string" || !HOST.test(claims.host)) return null;
    if (!Number.isInteger(claims.port) || claims.port < 1 || claims.port > 65535) return null;
    if (typeof claims.exp !== "number" || claims.exp <= now || claims.exp - now > MAX_TICKET_MS) return null;
    if (claims.via !== undefined && (typeof claims.via !== "string" || !UUID.test(claims.via))) return null;
    return claims;
}

/** Spent tickets, by session id, until they would have expired anyway. */
export function createSpentSet() {
    const spent = new Map();
    return {
        /** True the first time a session id is spent, false every time after. */
        spend(claims, now = Date.now()) {
            for (const [sid, exp] of spent) if (exp <= now) spent.delete(sid);
            if (spent.has(claims.sid)) return false;
            spent.set(claims.sid, claims.exp);
            return true;
        }
    };
}

/**
 * Spent tickets shared by every process that mounts `dir`: the standalone
 * gateway's workers and the sidecar fallback all spend into the same folder, so
 * a ticket used against one is refused by the others. A ticket is spent by
 * creating `spent/<sid>` exclusively (`wx`), which the filesystem makes atomic
 * across processes. When the folder cannot be written the set still refuses
 * what this process has seen, as `createSpentSet` does. Expired entries are
 * swept at most once a minute.
 * @param {string} dir - the shared volume (`POLARIS_DESKTOP_GATEWAY_DIR`)
 * @param {object} [fsImpl] - for tests
 */
export function createVolumeSpentSet(dir, fsImpl = { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync }) {
    const local = createSpentSet();
    const folder = join(dir, "spent");
    let sweptAt = -Infinity;
    const sweep = (now) => {
        if (now - sweptAt < 60_000) return;
        sweptAt = now;
        try {
            for (const name of fsImpl.readdirSync(folder)) {
                const path = join(folder, name);
                try {
                    if (Number(fsImpl.readFileSync(path, "utf8")) <= now) fsImpl.unlinkSync(path);
                } catch {
                    // Another process swept it first.
                }
            }
        } catch {
            // No folder yet: nothing to sweep.
        }
    };
    return {
        spend(claims, now = Date.now()) {
            if (!local.spend(claims, now)) return false;
            sweep(now);
            try {
                fsImpl.mkdirSync(folder, { recursive: true, mode: 0o700 });
                fsImpl.writeFileSync(join(folder, claims.sid), String(claims.exp), { flag: "wx", mode: 0o600 });
                return true;
            } catch (error) {
                // Spent by another process; any other failure leaves this process's own record.
                return error?.code !== "EEXIST";
            }
        }
    };
}

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

/**
 * Why an address is never dialed, or null when it may be: this box's own
 * loopback, an unspecified or link-local address (cloud metadata lives at
 * 169.254.169.254), multicast and broadcast. Private ranges are allowed: an
 * office network is exactly what this reaches. Pure.
 */
export function refusedAddress(ip) {
    const family = net.isIP(ip);
    if (family === 4) {
        const [a, b] = ip.split(".").map(Number);
        if (a === 127) return "loopback";
        if (a === 0) return "unspecified";
        if (a === 169 && b === 254) return "link-local";
        if (a >= 224) return "multicast";
        return null;
    }
    if (family === 6) {
        const lower = ip.toLowerCase();
        if (lower === "::1") return "loopback";
        if (lower === "::") return "unspecified";
        if (/^fe[89ab]/.test(lower)) return "link-local";
        if (lower.startsWith("ff")) return "multicast";
        const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
        if (mapped) return refusedAddress(mapped[1]);
        return null;
    }
    return "invalid";
}

// ---------------------------------------------------------------------------
// Why a dial failed
// ---------------------------------------------------------------------------

const MESH_SUFFIXES = [".ts.net", ".netbird.cloud", ".netbird.selfhosted", ".zt"];

/**
 * Whether an address or name belongs to a mesh VPN (Tailscale, Headscale,
 * NetBird hand out 100.64.0.0/10 and fd7a:115c:a1e0::/48). Pure; mirrors
 * `meshAddress` in the app's model/reach.ts.
 */
export function meshAddress(host) {
    const value = String(host).toLowerCase().replace(/^\[|\]$/g, "");
    if (net.isIP(value) === 4) {
        const [a, b] = value.split(".").map(Number);
        return a === 100 && b >= 64 && b <= 127;
    }
    if (value.includes(":")) return /^fd7a:115c:a1e0:/.test(value);
    return MESH_SUFFIXES.some((suffix) => value.endsWith(suffix));
}

const NOT_FOUND = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_NONAME", "EAI_FAIL"]);

/**
 * One dial's verdict: `reachable`, or why not. Pure; the same table as
 * `classifyDial` in the app's model/reach.ts, and a test holds the two together.
 */
export function dialVerdict({ host, stage, code }) {
    if (code === "ok") return "reachable";
    if (stage === "connector") return "connectorDown";
    if (stage === "jump") {
        if (code === "login") return "jumpLogin";
        if (code === "identity") return "jumpIdentity";
        return "jumpUnreachable";
    }
    if (stage === "forward") {
        if (code === "prohibited") return "jumpForward";
        if (code === "ECONNREFUSED" || code === "refused") return "refused";
        return "noAnswer";
    }
    if (code === "ECONNREFUSED") return "refused";
    if (NOT_FOUND.has(code)) return meshAddress(host) ? "privateNetwork" : "unresolved";
    // Any other silence from a mesh address is this server not being on that network.
    return meshAddress(host) ? "privateNetwork" : "noAnswer";
}

/** Where and why an `open` failed, for `dialVerdict`. */
export function dialFailure(error) {
    if (error instanceof TunnelError) return { stage: error.failure.stage, code: error.failure.code };
    if (error instanceof SocksError) return { stage: error.stage, code: error.code };
    return { stage: "target", code: String(error?.code ?? "") };
}

async function resolveTarget(host) {
    const bare = host.replace(/^\[|\]$/g, "");
    const ip = net.isIP(bare) ? bare : (await lookup(bare)).address;
    const refused = refusedAddress(ip);
    if (refused) throw Object.assign(new Error(`address refused (${refused})`), { code: "EREFUSED_TARGET" });
    return ip;
}

function dial(ip, port) {
    return new Promise((resolve, reject) => {
        const socket = net.connect({ host: ip, port });
        const timer = setTimeout(() => {
            socket.destroy();
            reject(Object.assign(new Error("connect timed out"), { code: "ETIMEDOUT" }));
        }, CONNECT_TIMEOUT_MS);
        socket.once("connect", () => {
            clearTimeout(timer);
            socket.setNoDelay(true);
            socket.setKeepAlive(true, 30_000);
            resolve(socket);
        });
        socket.once("error", (error) => {
            clearTimeout(timer);
            reject(error);
        });
    });
}

/**
 * A computer as the jump host sees it: the jump host's own address is resolved
 * and checked here (it is dialed from this box), the computer's is resolved
 * there. A literal loopback or link-local computer is refused even so: through
 * a jump host it would be that host's own services.
 */
async function tunnelTarget(via, host, port, resolve, tunnel, capture) {
    const jumpIp = await resolve(via.host);
    const bare = host.replace(/^\[|\]$/g, "");
    if (net.isIP(bare) && refusedAddress(bare)) {
        throw Object.assign(new Error("address refused"), { code: "EREFUSED_TARGET" });
    }
    const auth = via.privateKey
        ? { method: "key", privateKey: via.privateKey, passphrase: via.passphrase || undefined }
        : { method: "password", password: via.password ?? "" };
    return tunnel(
        {
            host: jumpIp,
            port: via.port,
            username: via.username,
            auth,
            // Pinned when the path was saved; an empty list refuses (fail-closed).
            pinnedHostKey: capture ? undefined : (via.hostKeys ?? []),
            onHostKey: capture,
            readyTimeoutMs: CONNECT_TIMEOUT_MS
        },
        bare,
        port
    );
}

// ---------------------------------------------------------------------------
// Tailnet paths: SOCKS5 through the path's connector
// ---------------------------------------------------------------------------

/** A SOCKS5 dial that failed: at the connector itself, or past it at the computer. */
export class SocksError extends Error {
    constructor(stage, code, message) {
        super(message);
        this.stage = stage;
        this.code = code;
    }
}

/** RFC 1928 reply codes past the connector: refused (5), everything else unanswered. */
function socksReplyCode(reply) {
    return reply === 5 ? "refused" : "noAnswer";
}

/**
 * The CONNECT request for a computer: an IPv4 address as one, anything else
 * (an IPv6 address, a MagicDNS name) as a name the connector resolves on the
 * tailnet. Pure.
 */
export function socksConnectRequest(host, port) {
    const bare = String(host).replace(/^\[|\]$/g, "");
    let address;
    if (net.isIP(bare) === 4) {
        address = Buffer.from([1, ...bare.split(".").map(Number)]);
    } else {
        const name = Buffer.from(bare, "utf8");
        if (name.length === 0 || name.length > 255) throw new SocksError("forward", "noAnswer", "invalid name");
        address = Buffer.concat([Buffer.from([3, name.length]), name]);
    }
    const tail = Buffer.alloc(2);
    tail.writeUInt16BE(port);
    return Buffer.concat([Buffer.from([5, 1, 0]), address, tail]);
}

/**
 * Read exactly what a SOCKS5 exchange needs from the socket, without losing a
 * byte that follows it: whatever arrives after the reply belongs to the session.
 */
function socksHandshake(socket, request) {
    return new Promise((resolve, reject) => {
        let buffered = Buffer.alloc(0);
        let step = "method";
        const timer = setTimeout(() => fail(new SocksError("forward", "ETIMEDOUT", "the connector did not answer in time")), CONNECT_TIMEOUT_MS);
        const cleanup = () => {
            clearTimeout(timer);
            socket.off("data", onData);
            socket.off("error", onError);
            socket.off("close", onClose);
        };
        const fail = (error) => {
            cleanup();
            socket.destroy();
            reject(error);
        };
        const onError = (error) => fail(new SocksError("connector", String(error?.code ?? "EPIPE"), error?.message ?? "connector error"));
        const onClose = () => fail(new SocksError("connector", "ECONNRESET", "the connector closed the connection"));
        const onData = (chunk) => {
            buffered = Buffer.concat([buffered, chunk]);
            if (step === "method") {
                if (buffered.length < 2) return;
                if (buffered[0] !== 5 || buffered[1] !== 0) return fail(new SocksError("connector", "EPROTO", "the connector refused the handshake"));
                buffered = buffered.subarray(2);
                step = "reply";
                socket.write(request);
            }
            if (step === "reply") {
                if (buffered.length < 5) return;
                if (buffered[0] !== 5) return fail(new SocksError("connector", "EPROTO", "the connector answered out of protocol"));
                if (buffered[1] !== 0) return fail(new SocksError("forward", socksReplyCode(buffered[1]), `the connector could not reach the computer (${buffered[1]})`));
                const kind = buffered[3];
                const length = kind === 1 ? 10 : kind === 4 ? 22 : kind === 3 ? 7 + buffered[4] : -1;
                if (length < 0) return fail(new SocksError("connector", "EPROTO", "the connector answered out of protocol"));
                if (buffered.length < length) return;
                const leftover = buffered.subarray(length);
                // Paused before the listener goes, so nothing the computer sends
                // next is emitted to nobody; the relay resumes it.
                socket.pause();
                cleanup();
                if (leftover.length > 0) socket.unshift(leftover);
                resolve(socket);
            }
        };
        socket.on("data", onData);
        socket.once("error", onError);
        socket.once("close", onClose);
        // One method offered: no authentication. The connector is on a network
        // only the dashboard shares, which is what stands in for a sign-in.
        socket.write(Buffer.from([5, 1, 0]));
    });
}

/**
 * A computer through a tailnet path's connector. A literal loopback or
 * link-local computer, or `localhost`, is refused: through the connector it
 * would be the connector's own services.
 */
async function socksTarget(via, host, port, resolve, connect) {
    const bare = host.replace(/^\[|\]$/g, "");
    if ((net.isIP(bare) && refusedAddress(bare)) || /^localhost\.?$/i.test(bare) || /\.localhost\.?$/i.test(bare)) {
        throw Object.assign(new Error("address refused"), { code: "EREFUSED_TARGET" });
    }
    const request = socksConnectRequest(bare, port);
    let socket;
    try {
        socket = await connect(await resolve(via.socks.host), via.socks.port);
    } catch (error) {
        throw new SocksError("connector", String(error?.code ?? "ECONNREFUSED"), "the network's connector is not running");
    }
    return socksHandshake(socket, request);
}

/** A computer through its network path, whichever kind it is. */
function throughPath(via, host, port, resolve, tunnel, connect, capture) {
    return via.socks ? socksTarget(via, host, port, resolve, connect) : tunnelTarget(via, host, port, resolve, tunnel, capture);
}

/** The Windows Sockets code for a failed dial, a jump host's own failure included. */
function dialCode(error) {
    if (error instanceof TunnelError) return error.failure.stage === "jump" ? 10060 : 10061;
    return wsaCode(error);
}

// ---------------------------------------------------------------------------
// Where the gateway reports to, and where its key comes from
// ---------------------------------------------------------------------------

/**
 * The secret tickets are signed with and the dashboard's internal calls are
 * keyed by. Inside the WebSocket sidecar that is `POLARIS_AUTH_SECRET`, as it
 * always was; a gateway running in a container of its own reads it from a
 * file the dashboard writes on a shared volume (`POLARIS_DESKTOP_SECRET_FILE`),
 * so the secret never has to travel through `.env`. An unreadable file reads
 * as no secret, which refuses every ticket rather than accepting any.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {(path: string) => string} [read]
 */
export function gatewaySecret(env = process.env, read = (path) => readFileSync(path, "utf8")) {
    const file = env.POLARIS_DESKTOP_SECRET_FILE;
    if (!file) return env.POLARIS_AUTH_SECRET || "";
    try {
        return read(file).trim();
    } catch {
        return "";
    }
}

/**
 * The key on the volume the dashboard shares with the standalone gateway, read
 * when asked and kept once found. The sidecar accepts it beside its own, since
 * a dashboard with that volume signs every ticket with it; until the dashboard
 * has written it there is nothing to read, so a miss is tried again later
 * rather than remembered. Never throws.
 * @param {string | undefined} file
 * @param {(path: string) => string} [read]
 * @param {() => number} [now]
 */
export function sharedTicketKey(file, read = (path) => readFileSync(path, "utf8"), now = Date.now) {
    let key = null;
    let triedAt = -Infinity;
    return () => {
        if (key || !file || now() - triedAt < 30_000) return key;
        triedAt = now();
        try {
            key = ticketKey(read(file).trim());
        } catch {
            key = null;
        }
        return key;
    };
}

/**
 * The volume the dashboard and the standalone gateway share: the key file and
 * the spent tickets live there. The default is the path both containers mount
 * it at, so an install with no variable for it still finds it.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function gatewayDir(env = process.env) {
    return env.POLARIS_DESKTOP_GATEWAY_DIR || "/desktop-gateway";
}

/**
 * A Check request from the dashboard, read into what `probe` takes, or null
 * when it is not one: a host name of at most 253 characters, a port in range,
 * a network path that is an object when there is one.
 * @param {unknown} body
 * @returns {{ host: string, port: number, via: object|null, capture: boolean } | null}
 */
export function probeRequest(body) {
    if (!body || typeof body !== "object") return null;
    const port = Number(body.port);
    if (typeof body.host !== "string" || body.host.length === 0 || body.host.length > 253) return null;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    const via = body.via && typeof body.via === "object" ? body.via : null;
    return { host: body.host, port, via, capture: body.capture === true };
}

/**
 * How long the session log is retried after a failed call. The dashboard is
 * recreated by an update while the standalone gateway keeps its sessions open,
 * so a report can meet no dashboard at all for a while; the log route is
 * idempotent per session and event, so sending one again is safe.
 */
export const REPORT_RETRY_MS = [1_000, 5_000, 15_000, 30_000, 60_000];

/** Whether a failed log call is worth sending again: no answer, or the dashboard's own failure. */
export function retryableReport(error, status) {
    if (error) return true;
    return status === 429 || status >= 500;
}

/**
 * The gateway's two calls back into the dashboard: the session log and a
 * network path's sign-in. `base` is the dashboard's own address; inside the
 * sidecar that is loopback on the app's port, as it always was. `internalKey`
 * may be a function, asked on every call, for a key the dashboard writes later.
 * @param {{ base: string, internalKey: string | (() => string), fetchImpl?: typeof fetch, retryMs?: number[], sleep?: (ms: number) => Promise<void> }} options
 */
export function desktopCallbacks({
    base,
    internalKey,
    fetchImpl = fetch,
    retryMs = REPORT_RETRY_MS,
    sleep = (ms) => new Promise((done) => setTimeout(done, ms).unref?.())
}) {
    const keyOf = typeof internalKey === "function" ? internalKey : () => internalKey;
    const post = (path, body) =>
        fetchImpl(`${base}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-internal-key": keyOf() },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10_000)
        });
    return {
        report: async (event) => {
            for (let attempt = 0; ; attempt++) {
                let res = null;
                let failure = null;
                try {
                    res = await post("/api/deploy/remote-desktop", event);
                } catch (error) {
                    failure = error;
                }
                if (res?.ok) return;
                if (attempt >= retryMs.length || !retryableReport(failure, res?.status ?? 0)) {
                    throw failure ?? new Error(`remote desktop log answered ${res.status}`);
                }
                await sleep(retryMs[attempt]);
            }
        },
        // A network path's sign-in, for the session the dashboard recorded with it:
        // asked by session id, never carried by the browser.
        fetchVia: async (claims) => {
            const res = await post("/api/deploy/remote-desktop/via", { sid: claims.sid, via: claims.via }).catch(() => null);
            if (!res?.ok) return null;
            const body = await res.json().catch(() => null);
            return body?.via ?? null;
        }
    };
}

// ---------------------------------------------------------------------------
// The gateway
// ---------------------------------------------------------------------------

/**
 * @param {object} options
 * @param {Buffer | Buffer[] | (() => Buffer | Buffer[] | null)} options.key - from
 *   `ticketKey`; a function is asked on every ticket, for a key that may appear later
 * @param {(event: object) => Promise<void>} options.report - session events for the audit log
 * @param {Map} options.live - sockets by account, so an ended account's sessions end too
 * @param {(host: string) => Promise<string>} [options.resolve] - for tests
 * @param {(ip: string, port: number) => Promise<net.Socket>} [options.connect] - for tests
 * @param {(claims: object) => Promise<object|null>} [options.fetchVia] - a path's sign-in, by session
 * @param {Function} [options.tunnel] - for tests: `openTunnel`'s stand-in
 * @param {{ spend: (claims: object) => boolean }} [options.spent] - spent tickets;
 *   `createVolumeSpentSet` when several processes serve the same tickets
 */
export function createDesktopGateway({
    key,
    report,
    live,
    resolve = resolveTarget,
    connect = dial,
    fetchVia = async () => null,
    tunnel = openTunnel,
    spent = createSpentSet()
}) {

    const tell = (event) => void report(event).catch(() => {});
    /** A failure is told before the socket closes, so the screen reads the reason back. */
    const tellNow = (event) =>
        Promise.race([report(event).catch(() => {}), new Promise((done) => setTimeout(done, 3_000).unref?.())]);

    /**
     * The computer's stream: dialed, or through its network path. Rejects with
     * `reason` set on the error, the verdict the log and the screen show.
     */
    async function open(claims) {
        try {
            if (!claims.via) {
                const ip = await resolve(claims.host);
                return { stream: await connect(ip, claims.port), ip };
            }
            const via = await fetchVia(claims);
            if (!via) throw Object.assign(new Error("network path unavailable"), { reason: "networkOff" });
            return { stream: await throughPath(via, claims.host, claims.port, resolve, tunnel, connect), ip: claims.host };
        } catch (error) {
            const failure = error instanceof Error ? error : new Error(String(error));
            if (!failure.reason) failure.reason = dialVerdict({ host: claims.host, ...dialFailure(failure) });
            throw failure;
        }
    }

    /**
     * Whether the computer answers, as the app's Check button asks: the same
     * dial a session makes, then closed. With `capture`, the jump host's key is
     * read for pinning (a path being saved). Never throws.
     */
    async function probe({ host, port, via, capture = false }) {
        let hostKey;
        try {
            const stream = via
                ? await throughPath(via, host, port, resolve, tunnel, connect, capture ? (presented) => (hostKey = presented) : undefined)
                : await connect(await resolve(host), port);
            stream.destroy();
            return { reason: "reachable", hostKey };
        } catch (error) {
            return { reason: dialVerdict({ host, ...dialFailure(error) }), hostKey };
        }
    }

    function claim(token, proto) {
        const claims = verifyTicket(token, typeof key === "function" ? key() : key);
        if (!claims || claims.proto !== proto || !spent.spend(claims)) return null;
        return claims;
    }

    /** Both directions, counted, until either side ends. */
    function relay(ws, remote, claims, leftover) {
        let bytesIn = 0;
        let bytesOut = 0;
        let done = false;
        live.set(ws, claims.uid);
        tell({ sid: claims.sid, event: "connected" });
        const alive = setInterval(() => tell({ sid: claims.sid, event: "alive", bytesIn, bytesOut }), ALIVE_MS);
        alive.unref?.();
        const end = () => {
            if (done) return;
            done = true;
            clearInterval(alive);
            if (draining) clearInterval(draining);
            live.delete(ws);
            remote.destroy();
            if (ws.readyState === ws.OPEN) ws.close(1000, "session ended");
            tell({ sid: claims.sid, event: "ended", bytesIn, bytesOut });
        };
        if (leftover?.length) remote.write(leftover);
        // Every keystroke and mouse move is a few bytes: Nagle would hold each
        // one back until the previous segment is acknowledged.
        ws._socket?.setNoDelay?.(true);
        let draining = null;
        remote.on("data", (chunk) => {
            bytesIn += chunk.length;
            ws.send(chunk, { binary: true });
            // Back-pressure: a slow browser holds the computer back instead of
            // the sidecar queueing frames it will draw late. The bound is a
            // fraction of a second of video, not seconds of it, so input stays
            // answered by the screen it was typed against.
            if (!draining && ws.bufferedAmount > RELAY_HIGH_WATER) {
                remote.pause();
                draining = setInterval(() => {
                    if (ws.bufferedAmount < RELAY_LOW_WATER || ws.readyState !== ws.OPEN) {
                        clearInterval(draining);
                        draining = null;
                        remote.resume();
                    }
                }, 10);
            }
        });
        ws.on("message", (data) => {
            const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
            bytesOut += chunk.length;
            remote.write(chunk);
        });
        remote.on("close", end);
        remote.on("error", end);
        // A stream that came through a connector arrives paused (see
        // `socksHandshake`); a listener alone does not start it again.
        remote.resume();
        ws.on("close", end);
        ws.on("error", end);
    }

    /** A VNC session: the ticket is the subprotocol, then raw bytes. */
    async function acceptVnc(ws, req) {
        const token = String(req.headers["sec-websocket-protocol"] ?? "").split(",")[0].trim();
        const claims = claim(token, "vnc");
        if (!claims) return ws.close(DESKTOP_CLOSE.ticket, "invalid ticket");
        let socket;
        try {
            socket = (await open(claims)).stream;
        } catch (error) {
            console.error(`polaris desktop: VNC computer unreachable - ${error.reason}`);
            await tellNow({ sid: claims.sid, event: "unreachable", reason: error.reason });
            return ws.close(DESKTOP_CLOSE.unreachable, "computer unreachable");
        }
        if (ws.readyState !== ws.OPEN) return socket.destroy();
        relay(ws, socket, claims);
    }

    /** An RDP session: one RDCleanPath request, the X.224 and TLS done here, then plaintext. */
    function acceptRdp(ws) {
        let held = Buffer.alloc(0);
        let started = false;
        const onFirst = async (data) => {
            held = Buffer.concat([held, Buffer.isBuffer(data) ? data : Buffer.from(data)]);
            if (held.length > MAX_REQUEST_BYTES) return ws.close(DESKTOP_CLOSE.protocol, "request too large");
            const length = pduLength(held);
            if (length === null || held.length < length || started) return;
            started = true;
            ws.off("message", onFirst);
            const request = held.subarray(0, length);
            const leftover = held.subarray(length);
            await openRdp(ws, request, leftover);
        };
        ws.on("message", onFirst);
    }

    async function openRdp(ws, request, leftover) {
        let fields;
        try {
            fields = decodeRequest(request);
        } catch {
            return ws.close(DESKTOP_CLOSE.protocol, "not an RDCleanPath request");
        }
        const claims = claim(fields.proxyAuth, "rdp");
        if (!claims) {
            ws.send(encodeError({ httpStatus: 403 }), { binary: true });
            return ws.close(DESKTOP_CLOSE.ticket, "invalid ticket");
        }
        if (!fields.x224) {
            ws.send(encodeError({ httpStatus: 400 }), { binary: true });
            return ws.close(DESKTOP_CLOSE.protocol, "no X.224 request");
        }
        let socket;
        let ip;
        try {
            ({ stream: socket, ip } = await open(claims));
        } catch (error) {
            console.error(`polaris desktop: RDP computer unreachable - ${error.reason}`);
            await tellNow({ sid: claims.sid, event: "unreachable", reason: error.reason });
            ws.send(encodeError({ wsa: dialCode(error) }), { binary: true });
            return ws.close(DESKTOP_CLOSE.unreachable, "computer unreachable");
        }
        let secure;
        let x224;
        let certChain;
        try {
            ({ socket, x224, secure, certChain } = await rdpHandshakeRetrying(socket, fields.x224, async () => (await open(claims)).stream));
        } catch (error) {
            socket.destroy();
            console.error(`polaris desktop: RDP handshake failed - ${error?.code ?? error?.message}`);
            await tellNow({ sid: claims.sid, event: "failed", reason: "tls" });
            ws.send(encodeError({ tlsAlert: handshakeAlert(error), httpStatus: handshakeStatus(error) }), { binary: true });
            return ws.close(DESKTOP_CLOSE.tls, "handshake failed");
        }
        if (ws.readyState !== ws.OPEN) return secure.destroy();
        const serverAddr = net.isIPv6(ip) ? `[${ip}]:${claims.port}` : `${ip}:${claims.port}`;
        ws.send(encodeResponse({ x224, certChain, serverAddr }), { binary: true });
        relay(ws, secure, claims, leftover);
    }

    return { acceptRdp, acceptVnc, probe };
}
