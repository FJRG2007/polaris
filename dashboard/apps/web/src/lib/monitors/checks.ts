/**
 * What a check is, and whether one result of it counts as up.
 *
 * Pure: the network half (`lib/probe.ts`) gathers what it saw into a
 * `ProbeResult`, and the decision of up or down is made here, where it can be
 * tested without a socket.
 */

/**
 * `ping` is the latency check that times a TCP connection (kept under its
 * stored name); `icmp` is a real ping; `push` is a heartbeat the watched
 * service sends to Polaris, so nothing is dialed.
 */
import { metricHolds } from "./kinds";
export const CHECK_KINDS = [
    "http",
    "tcp",
    "dns",
    "ping",
    "icmp",
    "tls",
    "push",
    // gRPC health, a Prometheus figure, a game server's own status query, and
    // three judged from what Polaris runs (`lib/monitors/internal.ts`).
    "grpc",
    "prometheus",
    "game",
    "group",
    "database",
    "container"
] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];

export const DNS_TYPES = ["A", "AAAA", "CNAME", "MX", "TXT"] as const;
export type DnsType = (typeof DNS_TYPES)[number];

export const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;

/** The methods that only read, which anybody who edits a page may use. */
export const SAFE_METHODS: readonly string[] = ["GET", "HEAD"];

/** The shortest interval a check may run at. A status page is not a load test. */
export const MIN_INTERVAL_SEC = 30;
export const MAX_INTERVAL_SEC = 3600;
/** A heartbeat may be as rare as a weekly job. */
export const MAX_PUSH_INTERVAL_SEC = 7 * 24 * 3600;
/** How often a heartbeat's silence is looked at, whatever its own interval. */
export const PUSH_EVALUATE_SEC = 60;
export const MIN_TIMEOUT_MS = 1000;
export const MAX_TIMEOUT_MS = 15_000;
export const MAX_FAIL_AFTER = 10;
export const DEFAULT_FAIL_AFTER = 2;
export const DEFAULT_CERT_WARN_DAYS = 14;
export const MAX_REDIRECTS = 5;
/** What a check asks, as stored. */
export interface CheckSpec {
    readonly kind: CheckKind;
    readonly target: string;
    readonly port: number | null;
    readonly expectStatus: number | null;
    readonly keyword: string;
    readonly dnsType: DnsType | null;
    readonly dnsExpect: string;
    readonly timeoutMs: number;
    readonly method?: string;
    /** `Name: value`, one per line. */
    readonly headers?: string;
    readonly requestBody?: string;
    readonly followRedirects?: boolean;
    /** The keyword must be missing rather than present. */
    readonly keywordAbsent?: boolean;
    readonly jsonPath?: string;
    readonly jsonExpect?: string;
    /** game: the edition. group: the rule. */
    readonly variant?: string;
    /** `Name` or `Name: text` the response must carry. */
    readonly expectHeader?: string;
    readonly maxLatencyMs?: number | null;
}

/** What the network half saw. `error` is set when nothing usable came back. */
export type ProbeResult =
    | {
          readonly kind: "http";
          readonly status: number;
          readonly body: string;
          /** The response's headers, names in lower case. */
          readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
          readonly latencyMs: number;
          readonly certExpiresAt?: Date | null;
          /** Where a redirect led (followed) or points (not followed). */
          readonly redirectedTo?: string | null;
      }
    | { readonly kind: "tcp"; readonly latencyMs: number; readonly certExpiresAt?: Date | null }
    | { readonly kind: "dns"; readonly answers: readonly string[]; readonly latencyMs: number }
    | { readonly kind: "error"; readonly error: CheckError; readonly latencyMs: number | null };

/** Why a check failed, as a code the screens translate. */
export type CheckError =
    | "timeout"
    | "refused"
    | "unresolved"
    | "blocked"
    | "tls"
    | "certExpired"
    | "network"
    | "status"
    | "keyword"
    | "keywordPresent"
    | "json"
    | "header"
    | "slow"
    | "redirects"
    | "pingUnavailable"
    | "noBeat"
    | "reportedDown"
    | "dnsMismatch"
    | "dnsEmpty"
    | "notServing"
    | "metric"
    | "noGame"
    | "membersDown"
    | "notRunning";

export interface CheckOutcome {
    readonly ok: boolean;
    readonly latencyMs: number | null;
    readonly error: CheckError | null;
}

/** Whether an HTTP status is what the check expects: the exact one when it
 *  names one, any 2xx or 3xx otherwise. */
export function statusMatches(status: number, expected: number | null): boolean {
    if (expected !== null) return status === expected;
    return status >= 200 && status < 400;
}

/** Normalizes a DNS answer for comparison: case-insensitive, no trailing dot. */
export function normalizeDnsValue(value: string): string {
    return value.trim().toLowerCase().replace(/\.$/, "");
}

/** The segments of a JSON path such as `data.items[0].state` (a leading `$` is optional). */
export function jsonPathSegments(path: string): string[] {
    return path
        .trim()
        .replace(/^\$\.?/, "")
        .split(/[.[\]]+/)
        .map((part) => part.replace(/^["']|["']$/g, ""))
        .filter(Boolean);
}

/**
 * Whether the JSON body holds the expected value at `path`: the value written
 * as text, or any value at all when none is expected. Only the document's own
 * properties are followed, never anything inherited.
 */
export function jsonMatches(body: string, path: string, expected: string): boolean {
    let value: unknown;
    try {
        value = JSON.parse(body);
    } catch {
        return false;
    }
    for (const segment of jsonPathSegments(path)) {
        if (value === null || typeof value !== "object" || !Object.hasOwn(value, segment)) {
            return false;
        }
        value = (value as Record<string, unknown>)[segment];
    }
    if (!expected) return true;
    const text = typeof value === "object" ? JSON.stringify(value) : String(value);
    return text === expected;
}

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
/** Headers the client sets itself, or that would change what is being dialed. */
const RESERVED_HEADERS = new Set([
    "host",
    "content-length",
    "transfer-encoding",
    "connection",
    "upgrade",
    "expect"
]);
export const MAX_HEADERS = 20;

/** `Name: value` lines as a header map, or null when any line is not one. */
export function parseHeaders(text: string): Record<string, string> | null {
    const headers: Record<string, string> = {};
    const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
    if (lines.length > MAX_HEADERS) return null;
    for (const line of lines) {
        const at = line.indexOf(":");
        if (at <= 0) return null;
        const name = line.slice(0, at).trim();
        const value = line.slice(at + 1).trim();
        if (!HEADER_NAME.test(name) || RESERVED_HEADERS.has(name.toLowerCase())) return null;
        // Printable latin-1 only: what an HTTP header can carry.
        if (/[^\t\x20-\x7e\x80-\xff]/.test(value)) return null;
        headers[name.toLowerCase()] = value;
    }
    return headers;
}

/** Whether the response carries the header, and the text when one is given.
 *  The name is compared without case, the text as written. */
export function headerMatches(
    headers: Readonly<Record<string, string | string[] | undefined>>,
    expected: string
): boolean {
    const at = expected.indexOf(":");
    const name = (at < 0 ? expected : expected.slice(0, at)).trim().toLowerCase();
    const text = at < 0 ? "" : expected.slice(at + 1).trim();
    const value = headers[name];
    if (value === undefined) return false;
    return [value].flat().join(", ").includes(text);
}

/** Whole days until a certificate expires; negative once it has. */
export function certDaysLeft(expiresAt: Date, now: Date): number {
    return Math.floor((expiresAt.getTime() - now.getTime()) / 86_400_000);
}

function judge(spec: CheckSpec, result: ProbeResult): CheckError | null {
    if (result.kind === "error") return result.error;
    if (spec.kind === "prometheus") {
        if (result.kind !== "http" || result.status >= 400) return "status";
        return metricHolds(result.body, spec.jsonPath ?? "", spec.jsonExpect ?? "")
            ? null
            : "metric";
    }
    if (result.kind === "http") {
        if (!statusMatches(result.status, spec.expectStatus)) return "status";
        if (spec.keyword) {
            const found = result.body.includes(spec.keyword);
            if (spec.keywordAbsent ? found : !found) {
                return spec.keywordAbsent ? "keywordPresent" : "keyword";
            }
        }
        if (spec.jsonPath && !jsonMatches(result.body, spec.jsonPath, spec.jsonExpect ?? "")) {
            return "json";
        }
        if (spec.expectHeader && !headerMatches(result.headers ?? {}, spec.expectHeader)) {
            return "header";
        }
    }
    if (result.kind === "dns") {
        if (result.answers.length === 0) return "dnsEmpty";
        const wanted = normalizeDnsValue(spec.dnsExpect);
        if (wanted && !result.answers.some((answer) => normalizeDnsValue(answer) === wanted)) {
            return "dnsMismatch";
        }
    }
    if (spec.maxLatencyMs && result.latencyMs > spec.maxLatencyMs) return "slow";
    return null;
}

/** Decides one run of a check from what the network half saw. */
export function evaluate(spec: CheckSpec, result: ProbeResult): CheckOutcome {
    const error = judge(spec, result);
    return { ok: error === null, latencyMs: result.latencyMs, error };
}

/**
 * How a heartbeat check stands: null while its first beat is still due, down
 * once nothing has arrived for the interval and its grace, or when the last
 * beat said it failed.
 */
export function heartbeatOutcome(
    state: {
        readonly lastBeatAt: Date | null;
        readonly beatDown: boolean;
        /** When the check started waiting: made, or switched on again. */
        readonly armedAt: Date;
        readonly intervalSec: number;
        readonly graceSec: number;
    },
    now: Date
): CheckOutcome | null {
    const beat = state.lastBeatAt && state.lastBeatAt >= state.armedAt ? state.lastBeatAt : null;
    const since = now.getTime() - (beat ?? state.armedAt).getTime();
    if (since > (state.intervalSec + state.graceSec) * 1000) {
        return { ok: false, latencyMs: null, error: "noBeat" };
    }
    if (!beat) return null;
    if (state.beatDown) return { ok: false, latencyMs: null, error: "reportedDown" };
    return { ok: true, latencyMs: null, error: null };
}

/**
 * Whether this run changes what the person has been told. A monitor is
 * announced as down once, after `failAfter` failed runs in a row, and as up
 * once, on the first good run after that. While `muted` (a maintenance window)
 * nothing is announced, and a failure that outlasts it is announced then.
 */
export function alertStep(state: {
    readonly ok: boolean;
    readonly failStreak: number;
    readonly alertedDownAt: Date | null;
    readonly failAfter: number;
    readonly muted: boolean;
    readonly now: Date;
}): { failStreak: number; alertedDownAt: Date | null; notify: "down" | "up" | null } {
    if (state.ok) {
        return {
            failStreak: 0,
            alertedDownAt: null,
            notify: state.alertedDownAt && !state.muted ? "up" : null
        };
    }
    // Held a little above any threshold, so a long outage never overflows the column.
    const failStreak = Math.min(state.failStreak + 1, 1_000_000);
    const announce = !state.alertedDownAt && !state.muted && failStreak >= state.failAfter;
    return {
        failStreak,
        alertedDownAt: announce ? state.now : state.alertedDownAt,
        notify: announce ? "down" : null
    };
}
/** The port a TCP or ping check dials when none is given. */
export function defaultPort(kind: CheckKind): number | null {
    return kind === "ping" || kind === "tls" ? 443 : null;
}

/** When a check runs next, from when it last ran, never sooner than the minimum. */
export function nextRunAt(from: Date, intervalSec: number): Date {
    const seconds = Math.min(MAX_INTERVAL_SEC, Math.max(MIN_INTERVAL_SEC, intervalSec));
    return new Date(from.getTime() + seconds * 1000);
}

/** A timeout held inside the bounds the runner allows. */
export function clampTimeout(timeoutMs: number): number {
    return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(timeoutMs)));
}

/**
 * Whether an address may be dialed by a check.
 *
 * Private ranges are allowed on purpose: a status page for a home server is
 * mostly about machines on the same network, and the person who types the
 * target is an administrator. What is refused is what is never a service the
 * operator runs and is the classic way to reach inside the host: loopback (the
 * dashboard's own container), link-local (the cloud metadata address lives
 * there), the unspecified address and multicast.
 */
export function addressAllowed(address: string): boolean {
    const value = address.trim().toLowerCase();
    if (value.includes(":")) {
        const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
        if (mapped) return addressAllowed(mapped[1]!);
        // The hexadecimal spelling of a mapped address, which is what a URL gives.
        const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(value);
        if (hex) {
            const high = parseInt(hex[1]!, 16);
            const low = parseInt(hex[2]!, 16);
            return addressAllowed(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
        }
        if (value === "::" || value === "::1") return false;
        if (/^fe[89ab][0-9a-f]:/.test(value)) return false;
        if (value.startsWith("ff")) return false;
        return true;
    }
    const parts = value.split(".").map((part) => Number(part));
    if (
        parts.length !== 4 ||
        parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
    ) {
        return false;
    }
    const [a = 0, b = 0] = parts;
    if (a === 0 || a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a >= 224) return false;
    return true;
}
