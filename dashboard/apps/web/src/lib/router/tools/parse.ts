/**
 * What a RouterOS router's tools print, as rows. Pure: every function takes the
 * records the REST API returned (every value a string) and returns what a screen
 * draws, so the shapes are asserted against recorded replies. Values the router
 * leaves out come back as null, never as zero.
 */

import type { RosRecord } from "../equipment/routeros";

const TIME_UNITS = {
    w: 604_800_000,
    d: 86_400_000,
    h: 3_600_000,
    m: 60_000,
    s: 1000,
    ms: 1,
    us: 0.001
} as const;

/**
 * A RouterOS time as milliseconds: `1ms234us`, `12ms`, `1s500ms`, `250us`, or a
 * bare number, which the traceroute table prints in milliseconds.
 */
export function parseRosTime(value: string | undefined): number | null {
    if (value === undefined) return null;
    const text = value.trim();
    if (text === "") return null;
    if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
    const found = [...text.matchAll(/(\d+(?:\.\d+)?)(ms|us|w|d|h|m|s)/g)];
    if (found.length === 0 || found.map((one) => one[0]).join("") !== text) return null;
    const total = found.reduce(
        (sum, one) => sum + Number(one[1]) * TIME_UNITS[one[2] as keyof typeof TIME_UNITS],
        0
    );
    return Math.round(total * 1000) / 1000;
}

function whole(value: string | undefined): number | null {
    if (value === undefined || !/^\d+$/.test(value.trim())) return null;
    return Number(value.trim());
}

function percent(value: string | undefined): number | null {
    if (value === undefined) return null;
    const found = /^(\d+(?:\.\d+)?)\s*%?$/.exec(value.trim());
    return found ? Number(found[1]) : null;
}

/* -------------------------------------------------------------------- ping */

export interface PingReply {
    readonly seq: number;
    readonly host: string;
    readonly ttl: number | null;
    readonly size: number | null;
    /** Round trip in milliseconds; null for a probe nobody answered. */
    readonly timeMs: number | null;
    /** The router's note on a failed probe (`timeout`, `host unreachable`), else empty. */
    readonly status: string;
}

export interface PingSummary {
    readonly sent: number;
    readonly received: number;
    readonly lossPercent: number;
    readonly minMs: number | null;
    readonly avgMs: number | null;
    readonly maxMs: number | null;
}

export interface PingResult {
    readonly replies: readonly PingReply[];
    readonly summary: PingSummary;
}

/** The totals of a run, from the replies alone: how a screen adding probes one at a time keeps them. */
export function summarizeReplies(replies: readonly PingReply[]): PingSummary {
    const times = replies.flatMap((one) => (one.timeMs === null ? [] : [one.timeMs]));
    const sent = replies.length;
    const mean = times.length ? times.reduce((a, b) => a + b, 0) / times.length : null;
    return {
        sent,
        received: times.length,
        lossPercent: sent === 0 ? 0 : Math.round(((sent - times.length) / sent) * 100),
        minMs: times.length ? Math.min(...times) : null,
        avgMs: mean === null ? null : Math.round(mean * 1000) / 1000,
        maxMs: times.length ? Math.max(...times) : null
    };
}

export function readPing(records: readonly RosRecord[]): PingResult {
    const replies: PingReply[] = records.map((one, index) => ({
        seq: whole(one.seq) ?? index,
        host: one.host ?? "",
        ttl: whole(one.ttl),
        size: whole(one.size),
        timeMs: parseRosTime(one.time),
        status: one.status ?? ""
    }));
    const last = records.at(-1) ?? {};
    const own = summarizeReplies(replies);
    const sent = whole(last.sent) ?? own.sent;
    const received = whole(last.received) ?? own.received;
    return {
        replies,
        summary: {
            sent,
            received,
            lossPercent:
                percent(last["packet-loss"]) ??
                (sent === 0 ? 0 : Math.round(((sent - received) / sent) * 100)),
            minMs: parseRosTime(last["min-rtt"]) ?? own.minMs,
            avgMs: parseRosTime(last["avg-rtt"]) ?? own.avgMs,
            maxMs: parseRosTime(last["max-rtt"]) ?? own.maxMs
        }
    };
}

/* -------------------------------------------------------------- traceroute */

export interface TraceHop {
    readonly hop: number;
    /** Empty for a hop that never answered. */
    readonly address: string;
    readonly lossPercent: number | null;
    readonly sent: number | null;
    readonly lastMs: number | null;
    readonly avgMs: number | null;
    readonly bestMs: number | null;
    readonly worstMs: number | null;
}

/**
 * The router prints the whole table again on every update, each pass a
 * `.section`; only the last pass is the answer. Without sections the records
 * are one pass.
 */
function lastPass(records: readonly RosRecord[]): RosRecord[] {
    const sections = records.map((one) => whole(one[".section"]) ?? 0);
    const final = sections.length ? Math.max(...sections) : 0;
    return records.filter((_, index) => sections[index] === final);
}

export function readTraceroute(records: readonly RosRecord[]): TraceHop[] {
    return lastPass(records)
        .map((one, index) => ({
            hop: index + 1,
            address: one.address ?? "",
            lossPercent: percent(one.loss),
            sent: whole(one.sent),
            lastMs: parseRosTime(one.last),
            avgMs: parseRosTime(one.avg),
            bestMs: parseRosTime(one.best),
            worstMs: parseRosTime(one.worst)
        }));
}

/* ------------------------------------------------------------------- torch */

export interface TorchRow {
    readonly src: string;
    readonly dst: string;
    readonly protocol: string;
    readonly srcPort: number | null;
    readonly dstPort: number | null;
    /** Bits a second the flow sent and received, as the router measured them. */
    readonly txBps: number;
    readonly rxBps: number;
    readonly srcName: string | null;
    readonly dstName: string | null;
}

/** Most flows a torch lists: the biggest, as a screen cannot read more. */
export const TORCH_ROWS = 50;

/**
 * `names` maps an address to what Polaris calls the device there. A torch with a
 * duration reprints its table on every refresh, so only the last pass is read.
 */
export function readTorch(
    records: readonly RosRecord[],
    names: ReadonlyMap<string, string> = new Map()
): TorchRow[] {
    const rows = lastPass(records).flatMap((one): TorchRow[] => {
        const src = one["src-address"] ?? "";
        const dst = one["dst-address"] ?? "";
        if (src === "" && dst === "") return [];
        return [
            {
                src,
                dst,
                protocol: one["ip-protocol"] ?? "",
                srcPort: whole(one["src-port"]),
                dstPort: whole(one["dst-port"]),
                txBps: whole(one.tx) ?? 0,
                rxBps: whole(one.rx) ?? 0,
                srcName: names.get(src) ?? null,
                dstName: names.get(dst) ?? null
            }
        ];
    });
    return rows.sort((a, b) => b.txBps + b.rxBps - (a.txBps + a.rxBps)).slice(0, TORCH_ROWS);
}

/* ----------------------------------------------------------------- traffic */

export interface InterfaceTraffic {
    readonly name: string;
    readonly rxBps: number;
    readonly txBps: number;
    readonly rxPps: number;
    readonly txPps: number;
}

export function readTraffic(records: readonly RosRecord[]): InterfaceTraffic[] {
    return records.flatMap((one): InterfaceTraffic[] =>
        one.name
            ? [
                  {
                      name: one.name,
                      rxBps: whole(one["rx-bits-per-second"]) ?? 0,
                      txBps: whole(one["tx-bits-per-second"]) ?? 0,
                      rxPps: whole(one["rx-packets-per-second"]) ?? 0,
                      txPps: whole(one["tx-packets-per-second"]) ?? 0
                  }
              ]
            : []
    );
}

/** `12.3 Mbps`: bits a second at the largest unit that keeps the number short. */
export function formatBps(bps: number): string {
    const units = ["bps", "kbps", "Mbps", "Gbps", "Tbps"]; // i18n-ignore
    let value = bps;
    let unit = 0;
    while (value >= 1000 && unit < units.length - 1) {
        value /= 1000;
        unit += 1;
    }
    return `${unit === 0 ? Math.round(value) : value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

/* ---------------------------------------------------------------- graphing */

/** Interfaces the router graphs: one record per entry, `all` standing for every interface. */
export function graphedInterfaces(records: readonly RosRecord[]): string[] {
    const names = records
        .filter((one) => one.disabled !== "true")
        .map((one) => one.interface ?? "")
        .filter((one) => one !== "");
    return [...new Set(names)];
}
