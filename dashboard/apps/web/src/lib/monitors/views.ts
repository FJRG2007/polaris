/**
 * A monitor as the screens read it. Types only, safe for the browser.
 */

export interface MonitorView {
    readonly id: string;
    readonly name: string;
    readonly tags: readonly string[];
    readonly kind: string;
    readonly target: string;
    readonly port: number | null;
    readonly expectStatus: number | null;
    readonly keyword: string;
    readonly dnsType: string | null;
    readonly dnsExpect: string;
    readonly intervalSec: number;
    readonly timeoutMs: number;
    readonly enabled: boolean;
    readonly lastStatus: string | null;
    readonly lastLatencyMs: number | null;
    readonly lastError: string | null;
    readonly lastCheckedAt: string | null;
    readonly variant: string;
    readonly locations: readonly string[];
    readonly method: string;
    /** Empty, like the body and the push token, for somebody who may not edit it. */
    readonly headers: string;
    readonly requestBody: string;
    readonly followRedirects: boolean;
    readonly keywordAbsent: boolean;
    readonly jsonPath: string;
    readonly jsonExpect: string;
    readonly expectHeader: string;
    readonly maxLatencyMs: number | null;
    readonly certWarnDays: number | null;
    readonly certExpiresAt: string | null;
    readonly pushToken: string | null;
    readonly graceSec: number;
    readonly lastBeatAt: string | null;
    readonly failAfter: number;
    readonly maintenanceStartsAt: string | null;
    readonly maintenanceEndsAt: string | null;
    readonly canEdit: boolean;
}

export interface Beat {
    readonly at: string;
    readonly ok: boolean;
}

export interface MonitorRow extends MonitorView {
    readonly uptime: {
        readonly "24h": number | null;
        readonly "7d": number | null;
        readonly "30d": number | null;
    };
    /** Oldest first. */
    readonly beats: readonly Beat[];
}

export interface MonitorList {
    readonly monitors: readonly MonitorRow[];
    /** Whether more match than were asked for. */
    readonly more: boolean;
    readonly tags: readonly string[];
    readonly down: number;
    /** Whether the reader may add a monitor. */
    readonly canCreate: boolean;
    /** Whether they may send more than a read (method, headers, body). */
    readonly manager: boolean;
}

/** What one test of a monitor saw, before it is saved. */
export interface ProbeAnswer {
    readonly ok: boolean;
    readonly status: number | null;
    readonly latencyMs: number | null;
    readonly error: string | null;
    readonly redirectedTo: string | null;
}
