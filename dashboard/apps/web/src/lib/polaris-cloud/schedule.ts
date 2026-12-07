/**
 * When the instance talks to Polaris Cloud. Pure, so every rule here is a test.
 *
 * The address is pushed the moment it changes: the scheduled pass reads the public
 * address every couple of minutes and sends a heartbeat as soon as it differs from
 * what the service last published. Otherwise a heartbeat only proves the instance
 * is alive, so it is sparse - never more often than the service asks, and never
 * more often than every fifteen minutes - and jittered, so a fleet that restarted
 * together after an update does not keep arriving together.
 *
 * A failed call backs off exponentially with full jitter, capped, and a call the
 * service refused for good (an unlinked credential) stops the loop altogether.
 */

/** The fewest seconds between two keep-alive heartbeats. */
export const KEEPALIVE_FLOOR_SECONDS = 15 * 60;
/** The most: a name is released after months without a connection, so a keep-alive
 *  must never drift past a few hours whatever the service answered. */
export const KEEPALIVE_CEILING_SECONDS = 6 * 60 * 60;

/** The first retry after a failure, and the longest any retry waits. */
export const BACKOFF_BASE_MS = 30_000;
export const BACKOFF_CAP_MS = 30 * 60_000;

/** Certificate orders: the first retry after a failed one, and the longest wait.
 *  Let's Encrypt limits failed orders, so this backs off far more slowly. */
export const CERT_BACKOFF_BASE_MS = 60 * 60_000;
export const CERT_BACKOFF_CAP_MS = 24 * 60 * 60_000;

/** Renew this long before the certificate expires (90-day certificates). */
export const CERT_RENEW_BEFORE_MS = 30 * 24 * 60 * 60_000;

/** How often the instance view (warnings, plan) is re-read without being asked. */
export const VIEW_REFRESH_MS = 6 * 60 * 60_000;

/** Delay until the next keep-alive, for an interval the service asked for.
 *  `random` is in [0, 1). */
export function keepAliveDelayMs(serviceIntervalSeconds: number, random: number): number {
    const asked = Number.isFinite(serviceIntervalSeconds) ? serviceIntervalSeconds : 0;
    const seconds = Math.min(KEEPALIVE_CEILING_SECONDS, Math.max(KEEPALIVE_FLOOR_SECONDS, asked));
    // Plus or minus ten percent.
    const jitter = 0.9 + 0.2 * clampUnit(random);
    return Math.round(seconds * 1000 * jitter);
}

/** Delay before retry number `failures` (1 for the first failure). Full jitter
 *  over the upper half, so retries spread out but never come back immediately. */
export function backoffMs(
    failures: number,
    random: number,
    base: number = BACKOFF_BASE_MS,
    cap: number = BACKOFF_CAP_MS
): number {
    const attempt = Math.max(1, Math.floor(failures));
    // 2^20 is far past any cap; bounding the exponent keeps the number finite.
    const ceiling = Math.min(cap, base * 2 ** Math.min(attempt - 1, 20));
    return Math.round(ceiling * (0.5 + 0.5 * clampUnit(random)));
}

function clampUnit(value: number): number {
    if (!Number.isFinite(value)) return 0.5;
    return Math.min(0.999_999, Math.max(0, value));
}

export type HeartbeatReason = "first" | "address" | "due";

export interface HeartbeatInputs {
    readonly now: number;
    /** When the last heartbeat went through, or null before the first. */
    readonly lastHeartbeatAt: number | null;
    /** When the next keep-alive is due. */
    readonly nextHeartbeatAt: number | null;
    /** No call before this, after a failure. */
    readonly retryAt: number | null;
    /** The IPv4 address the service last published for this instance. */
    readonly publishedIpv4: string | null;
    /** What the echo services say the address is now, or null when none answered. */
    readonly observedIpv4: string | null;
}

/** Whether to send a heartbeat now, and why. Null when nothing is due. */
export function heartbeatReason(input: HeartbeatInputs): HeartbeatReason | null {
    if (input.retryAt !== null && input.now < input.retryAt) return null;
    if (input.lastHeartbeatAt === null) return "first";
    if (input.observedIpv4 !== null && input.observedIpv4 !== input.publishedIpv4) return "address";
    if (input.nextHeartbeatAt === null || input.now >= input.nextHeartbeatAt) return "due";
    return null;
}

export interface CertificateInputs {
    readonly now: number;
    /** When the certificate on disk expires, or null when there is none for this name. */
    readonly expiresAt: number | null;
    /** No order before this, after a failed one (see `CERT_BACKOFF_*`). */
    readonly retryAt: number | null;
}

/** Whether to order (or renew) the certificate now. */
export function certificateDue(input: CertificateInputs): boolean {
    if (input.expiresAt !== null && input.expiresAt - input.now > CERT_RENEW_BEFORE_MS) return false;
    return input.retryAt === null || input.now >= input.retryAt;
}

/** When a failed order may be tried again: `failures` in a row so far. */
export function certificateRetryAt(now: number, failures: number, random: number): number {
    return now + backoffMs(failures, random, CERT_BACKOFF_BASE_MS, CERT_BACKOFF_CAP_MS);
}
