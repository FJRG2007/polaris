/**
 * RDCleanPath, the part both gateways share: the one in the deploy sidecar
 * (desktop-gateway.mjs) and the loopback one the desktop app runs so a person's
 * own computer can dial a desktop the server cannot reach
 * (clients/desktop/src/main/remote-desktop-gateway.ts).
 *
 * Only what is pure or bound to one socket lives here - the DER codec, the
 * X.224 exchange and the TLS handshake with the computer - so it imports
 * nothing but Node's own modules and bundles into either side.
 */

import tls from "node:tls";
import crypto from "node:crypto";

/** RDCleanPath's version number (IronRDP `VERSION_1`: 3389 + 1). */
export const RDCLEANPATH_VERSION = 3390;
const GENERAL_ERROR = 1;
/** The largest request accepted: an X.224 request and a ticket are well under 4 KiB. */
export const MAX_REQUEST_BYTES = 16 * 1024;
export const CONNECT_TIMEOUT_MS = 10_000;
/**
 * How much screen data may wait in the socket to the browser before the
 * computer is paused, and how far it drains before it is resumed. At a typical
 * 20-40 Mbit/s that is ~0.1-0.2 s of frames: enough to keep the link busy,
 * short enough that a click is not answered by a screen seconds old.
 */
export const RELAY_HIGH_WATER = 512 * 1024;
export const RELAY_LOW_WATER = 128 * 1024;

/** The Windows Sockets code IronRDP's error reports carry for a failed dial. */
export function wsaCode(error) {
    switch (error?.code) {
        case "ECONNREFUSED":
            return 10061;
        case "ETIMEDOUT":
            return 10060;
        case "EHOSTUNREACH":
            return 10065;
        case "ENETUNREACH":
            return 10051;
        case "ENOTFOUND":
        case "EAI_AGAIN":
            return 11001;
        default:
            return 10060;
    }
}

// ---------------------------------------------------------------------------
// DER, as much of it as RDCleanPath uses
// ---------------------------------------------------------------------------

function derLength(length) {
    if (length < 0x80) return Buffer.from([length]);
    const bytes = [];
    for (let rest = length; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag, content) {
    return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derInteger(value) {
    const bytes = [];
    let rest = BigInt(value);
    do {
        bytes.unshift(Number(rest & 0xffn));
        rest >>= 8n;
    } while (rest > 0n);
    if (bytes[0] & 0x80) bytes.unshift(0);
    return tlv(0x02, Buffer.from(bytes));
}

const explicit = (n, inner) => tlv(0xa0 | n, inner);
const sequence = (...parts) => tlv(0x30, Buffer.concat(parts));

/** One element at `offset`: its tag and where its content starts and ends. */
function readTlv(buf, offset) {
    if (offset + 2 > buf.length) return null;
    const tag = buf[offset];
    let length = buf[offset + 1];
    let start = offset + 2;
    if (length & 0x80) {
        const count = length & 0x7f;
        if (count === 0 || count > 4 || start + count > buf.length) return null;
        length = 0;
        for (let i = 0; i < count; i++) length = length * 256 + buf[start + i];
        start += count;
    }
    const end = start + length;
    return { tag, start, end };
}

/** The total size of the PDU at the head of `buf`, or null until enough bytes are in. */
export function pduLength(buf) {
    const head = readTlv(buf, 0);
    return head && head.tag === 0x30 ? head.end : null;
}

function readUint(buf, el) {
    if (el.tag !== 0x02 || el.end - el.start > 8) throw new Error("bad integer");
    let value = 0;
    for (let i = el.start; i < el.end; i++) value = value * 256 + buf[i];
    return value;
}

/**
 * The fields of an RDCleanPath request the gateway reads. Throws on anything
 * that is not one.
 */
export function decodeRequest(buf) {
    const outer = readTlv(buf, 0);
    if (!outer || outer.tag !== 0x30 || outer.end > buf.length) throw new Error("not an RDCleanPath PDU");
    const fields = {};
    for (let at = outer.start; at < outer.end; ) {
        const field = readTlv(buf, at);
        if (!field || field.end > outer.end || (field.tag & 0xe0) !== 0xa0) throw new Error("bad field");
        const inner = readTlv(buf, field.start);
        if (!inner || inner.end > field.end) throw new Error("bad field");
        const n = field.tag & 0x1f;
        if (n === 0) fields.version = readUint(buf, inner);
        else if (n === 2 && inner.tag === 0x0c) fields.destination = buf.subarray(inner.start, inner.end).toString("utf8");
        else if (n === 3 && inner.tag === 0x0c) fields.proxyAuth = buf.subarray(inner.start, inner.end).toString("utf8");
        else if (n === 5 && inner.tag === 0x0c) fields.preconnectionBlob = buf.subarray(inner.start, inner.end).toString("utf8");
        else if (n === 6 && inner.tag === 0x04) fields.x224 = Buffer.from(buf.subarray(inner.start, inner.end));
        at = field.end;
    }
    if (fields.version !== RDCLEANPATH_VERSION) throw new Error("unsupported RDCleanPath version");
    return fields;
}

/** The answer once the computer's TLS is up. */
export function encodeResponse({ x224, certChain, serverAddr }) {
    return sequence(
        explicit(0, derInteger(RDCLEANPATH_VERSION)),
        explicit(6, tlv(0x04, x224)),
        explicit(7, sequence(...certChain.map((cert) => tlv(0x04, cert)))),
        explicit(9, tlv(0x0c, Buffer.from(serverAddr, "utf8")))
    );
}

/** An error answer, with the dial's or the TLS alert's code where there is one. */
export function encodeError({ errorCode = GENERAL_ERROR, httpStatus, wsa, tlsAlert } = {}) {
    const parts = [explicit(0, derInteger(errorCode))];
    if (httpStatus !== undefined) parts.push(explicit(1, derInteger(httpStatus)));
    if (wsa !== undefined) parts.push(explicit(2, derInteger(wsa)));
    if (tlsAlert !== undefined) parts.push(explicit(3, derInteger(tlsAlert)));
    return sequence(explicit(0, derInteger(RDCLEANPATH_VERSION)), explicit(1, sequence(...parts)));
}

/** Reads one TPKT-framed X.224 packet (the connection confirm) from a socket. */
export function readTpkt(socket) {
    return new Promise((resolve, reject) => {
        let held = Buffer.alloc(0);
        const timer = setTimeout(() => finish(new Error("no X.224 answer")), CONNECT_TIMEOUT_MS);
        const finish = (error, packet) => {
            clearTimeout(timer);
            socket.off("data", onData);
            socket.off("error", finish);
            socket.off("close", onClose);
            if (error) reject(error);
            else resolve(packet);
        };
        const onClose = () => finish(new Error("closed before the X.224 answer"));
        const onData = (chunk) => {
            held = Buffer.concat([held, chunk]);
            if (held.length < 4) return;
            if (held[0] !== 3) return finish(new Error("not a TPKT"));
            const length = held.readUInt16BE(2);
            if (length < 4 || length > 4096) return finish(new Error("bad TPKT length"));
            if (held.length < length) return;
            // Nothing else is sent before TLS starts, so nothing is left over.
            socket.pause();
            finish(null, held.subarray(0, length));
        };
        socket.on("data", onData);
        socket.once("error", finish);
        socket.once("close", onClose);
        socket.resume();
    });
}

export function certChainOf(socket) {
    const chain = [];
    const seen = new Set();
    for (let cert = socket.getPeerCertificate(true); cert && cert.raw; cert = cert.issuerCertificate) {
        const id = cert.fingerprint256;
        if (seen.has(id)) break;
        seen.add(id);
        chain.push(Buffer.from(cert.raw));
    }
    return chain;
}

/**
 * What the TLS library's error says went wrong in the handshake, as the TLS
 * alert number it stands for: 40 handshake failure, 70 protocol version, 71
 * insufficient security. A connection the computer dropped mid-handshake is a
 * 40 as well (an old schannel often just hangs up). Undefined for anything
 * else (a timeout), so a caller never reports an alert nobody sent. OpenSSL
 * and BoringSSL (Electron) word the same alerts differently; both are matched.
 */
export function handshakeAlert(error) {
    const text = `${error?.code ?? ""} ${error?.message ?? ""}`.toUpperCase();
    if (/PROTOCOL_VERSION|UNSUPPORTED_PROTOCOL|NO_PROTOCOLS_AVAILABLE|WRONG_VERSION_NUMBER/.test(text)) return 70;
    if (/INSUFFICIENT_SECURITY/.test(text)) return 71;
    if (/HANDSHAKE_FAILURE|NO_SHARED_CIPHER|NO_CIPHERS|ECONNRESET|DISCONNECTED BEFORE SECURE|SOCKET HANG UP|CLOSED BEFORE|EPIPE/.test(text)) return 40;
    return undefined;
}

let legacyOptions;

/**
 * The permissive profile a Windows computer with old security settings needs,
 * the way FreeRDP's `/tls-seclevel:0` and `/tls:ciphers:...` and mstsc's own
 * schannel do: TLS 1.0 and up, every cipher at security level 0 (RSA key
 * exchange, SHA-1, CBC, 3DES), and classic key-exchange groups only, because
 * the hybrid post-quantum share a current OpenSSL or BoringSSL puts in the
 * hello is a large block an old RDP server may refuse outright. Each option is
 * kept only if this build's TLS library accepts it: BoringSSL (Electron) has no
 * `@SECLEVEL` cipher syntax and OpenSSL builds differ in what they enable.
 */
export function legacyTlsOptions() {
    if (legacyOptions) return legacyOptions;
    const secureOptions = crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT ?? 0;
    const candidates = [
        { minVersion: "TLSv1", ciphers: "ALL:@SECLEVEL=0", ecdhCurve: "X25519:P-256:P-384:P-521", secureOptions },
        { minVersion: "TLSv1", ciphers: "ALL:@SECLEVEL=0", secureOptions },
        { minVersion: "TLSv1", ecdhCurve: "X25519:P-256:P-384:P-521", secureOptions },
        { minVersion: "TLSv1", secureOptions },
        { minVersion: "TLSv1" }
    ];
    legacyOptions = candidates.find((options) => {
        try {
            tls.createSecureContext(options);
            return true;
        } catch {
            return false;
        }
    }) ?? {};
    return legacyOptions;
}

export function startTls(socket, options = {}) {
    return new Promise((resolve, reject) => {
        // The computer's certificate is self-signed more often than not; the
        // client checks it, as a desktop RDP client does, from the chain sent back.
        const secure = tls.connect({ socket, rejectUnauthorized: false, ...options });
        const timer = setTimeout(() => {
            secure.destroy();
            reject(new Error("TLS handshake timed out"));
        }, CONNECT_TIMEOUT_MS);
        secure.once("secureConnect", () => {
            clearTimeout(timer);
            resolve(secure);
        });
        secure.once("error", (error) => {
            clearTimeout(timer);
            reject(error);
        });
        socket.resume();
    });
}

/**
 * What the computer's X.224 connection confirm says about security (MS-RDPBCGR
 * 2.2.1.2): the protocol it chose (0 standard RDP security; 1 TLS, 2 CredSSP,
 * 4 RDSTLS and 8 CredSSP with early auth all start with TLS), the failure code it refused with (2 TLS not allowed, 3 no
 * certificate, ...), or neither when the confirm carries no negotiation at all,
 * which is a computer that only speaks standard RDP security.
 */
export function negotiationOf(confirm) {
    // TPKT (4) + X.224 CC (7), then an optional 8-byte RDP_NEG_RSP/RDP_NEG_FAILURE.
    if (!Buffer.isBuffer(confirm) || confirm.length < 19) return { protocol: 0 };
    const type = confirm[11];
    const value = confirm.readUInt32LE(15);
    if (type === 2) return { protocol: value };
    if (type === 3) return { failure: value };
    return { protocol: 0 };
}

/**
 * Thrown when the computer's confirm rules TLS out before it is tried: its
 * remote desktop is set to the standard RDP security layer only (or has no
 * certificate to offer), which IronRDP does not speak. Nothing is gained by
 * retrying, and a TLS hello sent to it would only hang until the timeout.
 */
export class SecurityLayerError extends Error {
    constructor(negotiation) {
        super(negotiation.failure !== undefined ? `the computer refused TLS (negotiation failure ${negotiation.failure})` : `the computer chose RDP security protocol ${negotiation.protocol}, not TLS`);
        this.securityLayer = true;
    }
}

/**
 * The HTTP status an RDCleanPath error carries for a handshake that failed with
 * no TLS alert to report, so the screen still tells it apart from a computer
 * that cannot be reached: 501 the computer will not do TLS at all (its security
 * layer), 504 it connected and then stopped answering, or answered with
 * something that is not RDP. Undefined when a TLS alert explains it.
 */
export function handshakeStatus(error) {
    if (error?.securityLayer) return 501;
    return handshakeAlert(error) === undefined ? 504 : undefined;
}

/**
 * The computer's half of an RDCleanPath session on a socket already open to
 * it: forwards the client's X.224 request, reads the answer and upgrades to TLS.
 */
export async function rdpHandshake(socket, x224Request, options = {}) {
    socket.write(x224Request);
    const x224 = await readTpkt(socket);
    const negotiation = negotiationOf(x224);
    if (negotiation.failure !== undefined || negotiation.protocol === 0) throw new SecurityLayerError(negotiation);
    const secure = await startTls(socket, options);
    return { x224, secure, certChain: certChainOf(secure) };
}

/**
 * `rdpHandshake`, and when the computer turns the TLS down (see
 * `handshakeAlert`) once more on a fresh connection - a failed handshake
 * leaves the old one dead - with the permissive profile. `redial` opens that
 * connection. Resolves with the socket the session ended up on; rejects with
 * the first failure, which is the one that explains it.
 */
export async function rdpHandshakeRetrying(socket, x224Request, redial) {
    try {
        return { socket, ...(await rdpHandshake(socket, x224Request)) };
    } catch (first) {
        socket.destroy();
        if (handshakeAlert(first) === undefined) throw first;
        let again;
        try {
            again = await redial();
            return { socket: again, ...(await rdpHandshake(again, x224Request, legacyTlsOptions())) };
        } catch {
            again?.destroy();
            throw first;
        }
    }
}
