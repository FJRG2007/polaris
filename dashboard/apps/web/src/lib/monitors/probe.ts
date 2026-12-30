/**
 * The network half of a check: dial the target and report what came back, for
 * `model/checks.ts` to decide.
 *
 * Every connection resolves its name here and dials only an address
 * `addressAllowed` accepts, for every address the name answers with, at the
 * moment of connecting - so a name cannot pass the check and then answer with
 * another address. A redirect is followed only when the check asks, at most
 * `MAX_REDIRECTS` hops, each held to the same address rule, and the check's own
 * headers and body never leave the origin they were written for. Bodies are
 * read up to a ceiling, only when a keyword or a JSON path asks for them.
 *
 * Server-only.
 */

import * as net from "node:net";
import * as http2 from "node:http2";
import { grpcHealthRequest, grpcServing } from "./kinds";
import * as dns from "node:dns";
import * as http from "node:http";
import * as https from "node:https";
import * as tls from "node:tls";
import { execFile } from "node:child_process";
import {
    MAX_REDIRECTS,
    addressAllowed,
    clampTimeout,
    parseHeaders,
    type CheckError,
    type CheckSpec,
    type ProbeResult
} from "./checks";

/** How much of a body is read to look for a keyword. */
const BODY_CEILING = 256 * 1024;
/** A metrics page is longer than a page read for a keyword. */
const METRICS_CEILING = 4 * 1024 * 1024;

const USER_AGENT = "Polaris-Monitor/1";

class Refused extends Error {
    constructor(readonly code: CheckError) {
        super(code);
    }
}

/** Resolves a name, refusing it when any address it answers with is not allowed. */
async function vetted(hostname: string): Promise<{ address: string; family: number }[]> {
    const bare = hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(bare)) {
        if (!addressAllowed(bare)) throw new Refused("blocked");
        return [{ address: bare, family: net.isIP(bare) }];
    }
    let found: dns.LookupAddress[];
    try {
        found = await dns.promises.lookup(bare, { all: true, verbatim: true });
    } catch {
        throw new Refused("unresolved");
    }
    if (found.length === 0) throw new Refused("unresolved");
    if (found.some((entry) => !addressAllowed(entry.address))) throw new Refused("blocked");
    return found.map((entry) => ({ address: entry.address, family: entry.family }));
}

/** A `lookup` for sockets that answers only with vetted addresses. */
const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
    vetted(hostname).then(
        (addresses) => {
            if (options.all)
                return (callback as unknown as (e: null, a: typeof addresses) => void)(
                    null,
                    addresses
                );
            callback(null, addresses[0]!.address, addresses[0]!.family);
        },
        (error: Error) => callback(error as NodeJS.ErrnoException, "", 0)
    );
};

function errorCode(caught: unknown): CheckError {
    if (caught instanceof Refused) return caught.code;
    const code = (caught as NodeJS.ErrnoException | null)?.code ?? "";
    if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT") return "timeout";
    if (code === "ECONNREFUSED" || code === "ECONNRESET") return "refused";
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "unresolved";
    if (code === "CERT_HAS_EXPIRED") return "certExpired";
    if (
        code.startsWith("ERR_TLS") ||
        code.startsWith("ERR_SSL") ||
        code.startsWith("CERT_") ||
        code.startsWith("UNABLE_TO_") ||
        code.includes("SELF_SIGNED")
    )
        return "tls";
    return "network";
}

/** When the certificate on a connected TLS socket stops being valid. */
function certExpiry(socket: unknown): Date | null {
    const held = socket as tls.TLSSocket | null;
    const until = held?.getPeerCertificate?.()?.valid_to;
    if (!until) return null;
    const at = new Date(until);
    return Number.isNaN(at.getTime()) ? null : at;
}

/** What one request is sent with; a redirect may change all of it but the deadline. */
export interface SentRequest {
    readonly url: URL;
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly body: string;
    readonly hops: number;
}

/** What a redirect asks next: 307 and 308 repeat the request, the others turn
 *  it into a read; another origin gets none of the check's headers or body. */
export function redirected(
    sent: SentRequest,
    status: number,
    location: string
): SentRequest | null {
    let url: URL;
    try {
        url = new URL(location, sent.url);
    } catch {
        return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const same = url.origin === sent.url.origin;
    const keep = status === 307 || status === 308;
    const method = keep || sent.method === "HEAD" ? sent.method : "GET";
    return {
        url,
        method,
        headers: same ? sent.headers : {},
        body: same && method === sent.method ? sent.body : "",
        hops: sent.hops + 1
    };
}

function probeHttp(
    spec: CheckSpec,
    timeoutMs: number,
    started: number,
    ceiling = BODY_CEILING
): Promise<ProbeResult> {
    return new Promise((resolve) => {
        let settled = false;
        let current: http.ClientRequest | null = null;
        const finish = (result: ProbeResult) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };
        const failed = (error: CheckError) => finish({ kind: "error", error, latencyMs: null });
        const fail = (caught: unknown) => failed(errorCode(caught));
        const timer = setTimeout(() => {
            current?.destroy();
            failed("timeout");
        }, timeoutMs);

        const send = (sent: SentRequest) => {
            // A redirect may name an address outright, which skips `lookup`.
            if (!literalAllowed({ kind: "http", target: sent.url.href })) return failed("blocked");
            const client = sent.url.protocol === "https:" ? https : http;
            const request = client.request(
                sent.url,
                {
                    method: sent.method,
                    lookup: guardedLookup,
                    headers: {
                        "user-agent": USER_AGENT,
                        accept: "*/*",
                        ...sent.headers,
                        ...(sent.body
                            ? { "content-length": String(Buffer.byteLength(sent.body)) }
                            : {})
                    },
                    agent: false
                },
                (response) => {
                    const latencyMs = Date.now() - started;
                    const status = response.statusCode ?? 0;
                    const location = response.headers.location;
                    if (spec.followRedirects && location && REDIRECTS.has(status)) {
                        response.destroy();
                        const next =
                            sent.hops < MAX_REDIRECTS ? redirected(sent, status, location) : null;
                        return next ? send(next) : failed("redirects");
                    }
                    const certExpiresAt = certExpiry(response.socket);
                    const redirectedTo =
                        sent.hops > 0
                            ? sent.url.href
                            : location && REDIRECTS.has(status)
                              ? (redirected(sent, status, location)?.url.href ?? null)
                              : null;
                    const answer = (body: string) =>
                        finish({
                            kind: "http",
                            status,
                            body,
                            headers: response.headers,
                            latencyMs,
                            certExpiresAt,
                            redirectedTo
                        });
                    if (!spec.keyword && !spec.jsonPath) {
                        answer("");
                        response.destroy();
                        return;
                    }
                    const chunks: Buffer[] = [];
                    let size = 0;
                    response.on("data", (chunk: Buffer) => {
                        chunks.push(chunk);
                        size += chunk.length;
                        if (size >= ceiling) response.destroy();
                    });
                    const done = () =>
                        answer(Buffer.concat(chunks).subarray(0, ceiling).toString("utf8"));
                    response.on("end", done);
                    response.on("close", done);
                    response.on("error", done);
                }
            );
            current = request;
            request.on("error", fail);
            request.end(sent.body || undefined);
        };

        try {
            send({
                url: new URL(spec.target),
                method: spec.method ?? "GET",
                headers: parseHeaders(spec.headers ?? "") ?? {},
                body: spec.requestBody ?? "",
                hops: 0
            });
        } catch (caught) {
            fail(caught);
        }
    });
}

const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

function probeTls(
    host: string,
    port: number,
    timeoutMs: number,
    started: number
): Promise<ProbeResult> {
    return new Promise((resolve) => {
        let settled = false;
        const bare = host.replace(/^\[|\]$/g, "");
        const socket = tls.connect({
            host: bare,
            port,
            lookup: guardedLookup,
            ...(net.isIP(bare) ? {} : { servername: bare })
        });
        const finish = (result: ProbeResult) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            socket.destroy();
            resolve(result);
        };
        const timer = setTimeout(
            () => finish({ kind: "error", error: "timeout", latencyMs: null }),
            timeoutMs
        );
        socket.once("secureConnect", () =>
            finish({
                kind: "tcp",
                latencyMs: Date.now() - started,
                certExpiresAt: certExpiry(socket)
            })
        );
        socket.once("error", (caught) =>
            finish({ kind: "error", error: errorCode(caught), latencyMs: null })
        );
    });
}

/** Runs the system's `ping` once: arguments only, never a shell, and only ever
 *  an address that was already vetted. */
export type PingRunner = (
    address: string,
    seconds: number
) => Promise<{ code: string | number | null; output: string }>;

const systemPing: PingRunner = (address, seconds) =>
    new Promise((resolve) => {
        execFile(
            "ping",
            ["-n", "-c", "1", "-W", String(seconds), address],
            { timeout: (seconds + 1) * 1000, windowsHide: true },
            (error, stdout, stderr) =>
                resolve({ code: error ? (error.code ?? null) : 0, output: `${stdout}${stderr}` })
        );
    });

export async function probeIcmp(
    host: string,
    timeoutMs: number,
    run: PingRunner = systemPing
): Promise<ProbeResult> {
    const [first] = await vetted(host);
    const answer = await run(first!.address, Math.ceil(timeoutMs / 1000));
    const time = /time[=<]\s*([\d.]+)\s*ms/i.exec(answer.output);
    if (answer.code === 0 && time) return { kind: "tcp", latencyMs: Math.round(Number(time[1])) };
    const unavailable =
        answer.code === "ENOENT" || /not permitted|permission denied/i.test(answer.output);
    return { kind: "error", error: unavailable ? "pingUnavailable" : "timeout", latencyMs: null };
}

function probeTcp(
    host: string,
    port: number,
    timeoutMs: number,
    started: number
): Promise<ProbeResult> {
    return new Promise((resolve) => {
        let settled = false;
        const socket = net.connect({
            host: host.replace(/^\[|\]$/g, ""),
            port,
            lookup: guardedLookup
        });
        const finish = (result: ProbeResult) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            socket.destroy();
            resolve(result);
        };
        const timer = setTimeout(
            () => finish({ kind: "error", error: "timeout", latencyMs: null }),
            timeoutMs
        );
        socket.once("connect", () => finish({ kind: "tcp", latencyMs: Date.now() - started }));
        socket.once("error", (caught) =>
            finish({ kind: "error", error: errorCode(caught), latencyMs: null })
        );
    });
}

async function probeDns(spec: CheckSpec, timeoutMs: number, started: number): Promise<ProbeResult> {
    const resolver = new dns.promises.Resolver({ timeout: timeoutMs, tries: 1 });
    const name = spec.target;
    try {
        let answers: string[];
        switch (spec.dnsType) {
            case "AAAA":
                answers = await resolver.resolve6(name);
                break;
            case "CNAME":
                answers = await resolver.resolveCname(name);
                break;
            case "MX":
                answers = (await resolver.resolveMx(name)).map((entry) => entry.exchange);
                break;
            case "TXT":
                answers = (await resolver.resolveTxt(name)).map((parts) => parts.join(""));
                break;
            default:
                answers = await resolver.resolve4(name);
        }
        return { kind: "dns", answers, latencyMs: Date.now() - started };
    } catch (caught) {
        const code = (caught as NodeJS.ErrnoException).code ?? "";
        if (code === "ENODATA" || code === "ENOTFOUND") {
            return { kind: "dns", answers: [], latencyMs: Date.now() - started };
        }
        return {
            kind: "error",
            error: code === "ETIMEOUT" ? "timeout" : "unresolved",
            latencyMs: null
        };
    }
}

/** Whether the check's host, when it is a literal address, may be dialed.
 *  A name is checked at connect time by `guardedLookup` instead. */
export function literalAllowed(spec: Pick<CheckSpec, "kind" | "target">): boolean {
    let host = spec.target;
    if (spec.kind === "http" || spec.kind === "prometheus") {
        try {
            host = new URL(spec.target).hostname;
        } catch {
            return false;
        }
    }
    const bare = host.replace(/^\[|\]$/g, "");
    return !net.isIP(bare) || addressAllowed(bare);
}

/** `grpc.health.v1.Health/Check`, over TLS unless the port is checked plain. */
function probeGrpc(spec: CheckSpec, timeoutMs: number, started: number): Promise<ProbeResult> {
    return new Promise((resolve) => {
        const port = spec.port ?? 443;
        const host = spec.target.includes(":") ? `[${spec.target.replace(/^\[|\]$/g, "")}]` : spec.target;
        const scheme = spec.variant === "plain" ? "http" : "https";
        const session = http2.connect(`${scheme}://${host}:${port}`, { lookup: guardedLookup });
        let settled = false;
        const finish = (result: ProbeResult) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            session.destroy();
            resolve(result);
        };
        const failed = (error: CheckError) => finish({ kind: "error", error, latencyMs: null });
        const timer = setTimeout(() => failed("timeout"), timeoutMs);
        session.on("error", (caught) => failed(errorCode(caught)));
        const stream = session.request({
            ":method": "POST",
            ":path": "/grpc.health.v1.Health/Check",
            "content-type": "application/grpc",
            te: "trailers",
            "user-agent": USER_AGENT
        });
        const chunks: Buffer[] = [];
        let held = 0;
        stream.on("data", (chunk: Buffer) => {
            held += chunk.length;
            if (held > 1024) return failed("notServing");
            chunks.push(chunk);
        });
        stream.on("error", (caught) => failed(errorCode(caught)));
        stream.on("end", () =>
            grpcServing(Buffer.concat(chunks))
                ? finish({ kind: "tcp", latencyMs: Date.now() - started })
                : failed("notServing")
        );
        stream.end(grpcHealthRequest(spec.keyword));
    });
}

/** A game's own status query, from the app that knows the protocols. */
async function probeGame(
    spec: CheckSpec,
    timeoutMs: number,
    started: number
): Promise<ProbeResult> {
    const { gamePinger } = await import("@/lib/app-extensions/registry");
    const ping = await gamePinger(spec.variant ?? "java");
    if (!ping) return { kind: "error", error: "noGame", latencyMs: null };
    const [address] = await vetted(spec.target);
    const answered = await ping(address!.address, spec.port ?? 25565, timeoutMs, spec.target);
    return answered
        ? { kind: "tcp", latencyMs: Date.now() - started }
        : { kind: "error", error: "refused", latencyMs: null };
}

/** Runs one check once. Never throws: every failure is a result. */
export async function probe(spec: CheckSpec): Promise<ProbeResult> {
    const timeoutMs = clampTimeout(spec.timeoutMs);
    const started = Date.now();
    try {
        // Node skips `lookup` when the host is already an address, so a typed
        // address is held to the same rule here, before any socket opens.
        if (spec.kind !== "dns" && !literalAllowed(spec)) {
            return { kind: "error", error: "blocked", latencyMs: null };
        }
        switch (spec.kind) {
            case "http":
                return await probeHttp(spec, timeoutMs, started);
            case "dns":
                return await probeDns(spec, timeoutMs, started);
            case "icmp":
                return await probeIcmp(spec.target, timeoutMs);
            case "tls":
                return await probeTls(spec.target, spec.port ?? 443, timeoutMs, started);
            case "push":
                // Nothing to dial: the runner judges it from the beats received.
                return { kind: "error", error: "noBeat", latencyMs: null };
            case "tcp":
            case "ping":
                return await probeTcp(spec.target, spec.port ?? 443, timeoutMs, started);
            case "grpc":
                return await probeGrpc(spec, timeoutMs, started);
            case "prometheus":
                return await probeHttp(
                    { ...spec, kind: "http", method: "GET", followRedirects: true },
                    timeoutMs,
                    started,
                    METRICS_CEILING
                );
            case "game":
                return await probeGame(spec, timeoutMs, started);
            case "group":
            case "database":
            case "container":
                // Judged from what Polaris holds, never dialed (`internal.ts`).
                return { kind: "error", error: "network", latencyMs: null };
        }
    } catch (caught) {
        return { kind: "error", error: errorCode(caught), latencyMs: null };
    }
}
