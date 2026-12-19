/**
 * The queues of a RouterOS router: a smart queue (CAKE or fq_codel) on each internet
 * line, and the simple queues an administrator writes by hand. Pure.
 *
 * Everything lives in `/queue/simple` and `/queue/type` under the key prefix
 * `queue:`; the per-device caps of the Clients screen are the same menu under
 * `client:` and are only read here, never written, so a cap has one source of
 * truth (`clients/rules.ts`) and shows in both places.
 *
 * Order matters in `/queue/simple`: the first queue a packet matches handles it.
 * Device caps stand ahead of the operator's queues (`ahead`); ours are appended
 * after them, and the smart queue of a line has to come after every queue that
 * names a host or a network, or it would swallow their traffic first. `queuePhases`
 * is how that holds when a queue is added after the smart queue exists.
 *
 * FastTrack skips simple queues, so one filter rule of ours (`fastTrackSteps`)
 * keeps the connections it would take off it while any queue of ours exists.
 */

import { z } from "zod";
import { timeOf } from "./clients/rules";
import type { RosRecord } from "./routeros";
import { parseFirewallTime, clockText } from "./firewall-time";
import { isDestination, scheduleSchema } from "./clients/shapes";
import { ownedKey, type CurrentState, type DesiredState, type OwnedRecord } from "./reconcile";

export const SIMPLE = "/queue/simple";
export const TYPE = "/queue/type";
export const PREFIX = "queue:";
const CLIENT_PREFIX = "client:limit:";

export const MAX_CUSTOM = 128;
export const MAX_SMART = 8;
export const RATE_MBPS = { min: 1, max: 100_000 } as const;

export const SMART_KINDS = ["cake", "fq_codel"] as const;
export type SmartKind = (typeof SMART_KINDS)[number];

/** The queue types Polaris keeps on the router, one per kind, never removed once made. */
export const typeName = (kind: SmartKind) =>
    kind === "cake" ? "polaris-cake" : "polaris-fq-codel";
const typeKind = (kind: SmartKind) => (kind === "cake" ? "cake" : "fq-codel");
const smartKey = (line: string) => `${PREFIX}smart:${line}`;
const customKey = (id: string) => `${PREFIX}simple:${id}`;
const typeKey = (kind: SmartKind) => `${PREFIX}type:${kind}`;
/** `0s-1d` over every day: the router's own way to say "always" for a queue. */
const ALWAYS = "0s-1d,sun,mon,tue,wed,thu,fri,sat";

/* ------------------------------------------------------------------ shapes */

const mbps = z.number().int("badRate").min(RATE_MBPS.min, "badRate").max(RATE_MBPS.max, "badRate");

const lineName = z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{1,32}$/, "badLine");

export const smartLineSchema = z.object({
    interface: lineName,
    kind: z.enum(SMART_KINDS),
    down: mbps,
    up: mbps
});
export type SmartLine = z.infer<typeof smartLineSchema>;

/** The whole set of lines that carry a smart queue; a line left out has none. */
export const smartInputSchema = z.object({
    routerId: z.string().uuid(),
    lines: z
        .array(smartLineSchema)
        .max(MAX_SMART, "tooMany")
        .refine((all) => new Set(all.map((one) => one.interface)).size === all.length, "duplicate")
});
export type SmartInput = z.infer<typeof smartInputSchema>;

/** A queue id: made on the server, kept in the record's comment. */
export const queueIdSchema = z.string().regex(/^[a-z0-9]{6,12}$/, "badId");

const burstSchema = z.object({
    down: mbps,
    up: mbps,
    seconds: z.number().int("badTime").min(1, "badTime").max(3600, "badTime")
});

export const customQueueSchema = z
    .object({
        routerId: z.string().uuid(),
        /** Absent for a new queue. */
        id: queueIdSchema.optional(),
        name: z
            .string()
            .trim()
            .regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/, "badName"),
        targets: z
            .array(z.string().trim().refine(isDestination, "badTarget"))
            .min(1, "badTarget")
            .max(8, "badTarget"),
        down: mbps,
        up: mbps,
        guaranteedDown: mbps.nullable().default(null),
        guaranteedUp: mbps.nullable().default(null),
        burst: burstSchema.nullable().default(null),
        /** A window that does not cross midnight: a queue has one `time` field. */
        schedule: scheduleSchema
            .refine((one) => one.from < one.to, "badTime")
            .nullable()
            .default(null),
        disabled: z.boolean().default(false)
    })
    .refine((one) => (one.guaranteedDown ?? 0) <= one.down && (one.guaranteedUp ?? 0) <= one.up, {
        message: "badGuarantee",
        path: ["guaranteedDown"]
    })
    .refine((one) => !one.burst || (one.burst.down >= one.down && one.burst.up >= one.up), {
        message: "badBurst",
        path: ["burst"]
    });
export type CustomQueue = z.infer<typeof customQueueSchema>;

export const removeQueueSchema = z.object({ routerId: z.string().uuid(), id: queueIdSchema });

/* ----------------------------------------------------------------- records */

/**
 * The smart queue of one line. The target is the line's interface, where RouterOS
 * counts what arrives from the internet as the target's "upload": the limit is
 * written download first, the reverse of a device's.
 */
export function smartRecords(lines: readonly SmartLine[]): OwnedRecord[] {
    const kinds = [...new Set(lines.map((one) => one.kind))];
    return [
        ...kinds.map((kind) => typeRecord(kind)),
        ...lines.map((line) => ({
            menu: SIMPLE,
            key: smartKey(line.interface),
            fields: {
                name: `polaris-sqm-${line.interface}`,
                target: line.interface,
                "max-limit": `${line.down}M/${line.up}M`,
                queue: `${typeName(line.kind)}/${typeName(line.kind)}`
            }
        }))
    ];
}

function typeRecord(kind: SmartKind): OwnedRecord {
    return {
        menu: TYPE,
        key: typeKey(kind),
        fields: { name: typeName(kind), kind: typeKind(kind) }
    };
}

/** The `time` field of a schedule, or the router's "always" so a removed one is cleared. */
export function queueTime(schedule: CustomQueue["schedule"]): string {
    return schedule ? timeOf(schedule.from, schedule.to, schedule.days) : ALWAYS;
}

export function customRecord(queue: CustomQueue & { id: string }): OwnedRecord {
    const pair = (up: number | null, down: number | null) => `${up ?? 0}M/${down ?? 0}M`;
    const burst = queue.burst;
    return {
        menu: SIMPLE,
        key: customKey(queue.id),
        fields: {
            name: queue.name,
            target: queue.targets.join(","),
            "max-limit": pair(queue.up, queue.down),
            "limit-at": pair(queue.guaranteedUp, queue.guaranteedDown),
            "burst-limit": burst ? pair(burst.up, burst.down) : "0/0",
            // A burst may run until the average climbs to four fifths of the cap.
            "burst-threshold": burst
                ? `${Math.floor(queue.up * 800)}k/${Math.floor(queue.down * 800)}k`
                : "0/0",
            "burst-time": burst ? `${burst.seconds}s/${burst.seconds}s` : "0s/0s",
            time: queueTime(queue.schedule),
            disabled: queue.disabled ? "yes" : "no"
        }
    };
}

/* ----------------------------------------------------------------- changes */

export type QueueChange =
    | { readonly kind: "smart"; readonly lines: readonly SmartLine[] }
    | { readonly kind: "save"; readonly queue: CustomQueue & { id: string } }
    | { readonly kind: "remove"; readonly id: string };

const WRITABLE: Readonly<Record<string, readonly string[]>> = {
    [SIMPLE]: [
        "name",
        "target",
        "max-limit",
        "limit-at",
        "burst-limit",
        "burst-threshold",
        "burst-time",
        "time",
        "disabled",
        "queue"
    ],
    [TYPE]: ["name", "kind"]
};

/** What the router holds of ours, then `change`: the full set to reconcile to. */
export function desiredQueues(current: CurrentState, change: QueueChange): DesiredState {
    const owned = new Map<string, OwnedRecord>();
    for (const menu of [TYPE, SIMPLE])
        for (const record of current.get(menu) ?? []) {
            const key = ownedKey(record);
            if (!key?.startsWith(PREFIX)) continue;
            owned.set(key, { menu, key, fields: pick(record, menu) });
        }
    if (change.kind === "smart") {
        for (const key of [...owned.keys()]) if (key.startsWith(smartKey(""))) owned.delete(key);
        for (const record of smartRecords(change.lines)) owned.set(record.key, record);
    } else if (change.kind === "save") {
        const record = customRecord(change.queue);
        owned.set(record.key, record);
    } else owned.delete(customKey(change.id));
    return {
        menus: [TYPE, SIMPLE],
        // Types first so a queue never names one that is not there yet; types are
        // kept once made, so nothing is removed ahead of the queue that uses it.
        owned: [
            ...[...owned.values()].filter((one) => one.menu === TYPE),
            ...[...owned.values()].filter((one) => one.menu === SIMPLE)
        ],
        foreign: [],
        ordered: [],
        scope: { [SIMPLE]: PREFIX },
        writable: WRITABLE
    };
}

function pick(record: Readonly<Record<string, string>>, menu: string): Record<string, string> {
    return Object.fromEntries(
        WRITABLE[menu]!.filter((field) => record[field] !== undefined).map((field) => [
            field,
            record[field]!
        ])
    );
}

/**
 * The states to apply, in order. A queue added while a smart queue exists is first
 * applied without the smart queue, which then comes back after it: appended last,
 * it never swallows the traffic the new queue names.
 */
export function queuePhases(current: CurrentState, change: QueueChange): DesiredState[] {
    const final = desiredQueues(current, change);
    if (change.kind !== "save") return [final];
    const key = customKey(change.queue.id);
    const known = (current.get(SIMPLE) ?? []).some((one) => ownedKey(one) === key);
    const smart = final.owned.filter((one) => one.key.startsWith(smartKey("")));
    if (known || smart.length === 0) return [final];
    return [{ ...final, owned: final.owned.filter((one) => !smart.includes(one)) }, final];
}

/** Whether `change` adds a queue past the ceiling it was not already past. */
export function overLimit(current: CurrentState, change: QueueChange): boolean {
    if (change.kind !== "save") return false;
    const held = (current.get(SIMPLE) ?? []).filter((one) =>
        ownedKey(one)?.startsWith(customKey(""))
    );
    const known = held.some((one) => ownedKey(one) === customKey(change.queue.id));
    return !known && held.length >= MAX_CUSTOM;
}

/** Whether `change` gives a queue a name another queue on the router already has. */
export function nameTaken(current: CurrentState, change: QueueChange): boolean {
    if (change.kind !== "save") return false;
    const key = customKey(change.queue.id);
    return (current.get(SIMPLE) ?? []).some(
        (one) => one.name === change.queue.name && ownedKey(one) !== key
    );
}

/* ---------------------------------------------------------------- fasttrack */

export const FILTER = "/ip/firewall/filter";
/** Outside `polaris:`, so the networks' own filter rules never take it away. */
export const FASTTRACK_TAG = "polaris-queue:fasttrack";
export const FASTTRACK_FIELDS = [".id", "chain", "action", "disabled", "dynamic", "comment"];

const isOn = (value: string | undefined) => value === "true" || value === "yes";

/**
 * FastTrack skips every simple queue, so while a queue of ours exists the
 * connections FastTrack would take are accepted just ahead of it instead. Only
 * when the router has a FastTrack rule; without one nothing is written.
 */
export function fastTrackSteps(
    filter: readonly RosRecord[],
    queued: boolean
): { add: RosRecord | null; remove: string[] } {
    const fasttrack = filter.findIndex(
        (one) =>
            one.chain === "forward" &&
            one.action === "fasttrack-connection" &&
            !isOn(one.disabled) &&
            !isOn(one.dynamic)
    );
    const ours = filter
        .map((one, index) => ({ one, index }))
        .filter(({ one }) => one.comment === FASTTRACK_TAG && one[".id"]);
    const keep = queued && fasttrack !== -1 ? ours.find(({ index }) => index < fasttrack) : null;
    return {
        add:
            queued && fasttrack !== -1 && !keep
                ? {
                      chain: "forward",
                      "connection-state": "established,related",
                      action: "accept",
                      comment: FASTTRACK_TAG,
                      "place-before": filter[fasttrack]![".id"]!
                  }
                : null,
        remove: ours.filter((entry) => entry !== keep).map(({ one }) => one[".id"]!)
    };
}

/* ------------------------------------------------------------------ reading */

export type QueueKind = "smart" | "client" | "custom" | "other";

/** One queue as a screen shows it. Rates are bits a second; null when unreadable. */
export interface QueueRow {
    readonly id: string;
    readonly kind: QueueKind;
    readonly name: string;
    /** The line for a smart queue, the addresses otherwise. */
    readonly targets: readonly string[];
    /** The device's MAC, for a cap set from the Clients screen. */
    readonly mac: string | null;
    readonly maxDown: number | null;
    readonly maxUp: number | null;
    readonly guaranteedDown: number | null;
    readonly guaranteedUp: number | null;
    readonly burst: { readonly down: number; readonly up: number; readonly seconds: number } | null;
    readonly schedule: {
        readonly days: string[];
        readonly from: string;
        readonly to: string;
    } | null;
    readonly liveDown: number | null;
    readonly liveUp: number | null;
    readonly disabled: boolean;
    /** Queue type name when it is one of ours, for a smart queue. */
    readonly smart: SmartKind | null;
}

/** `5M`, `1500k`, `2G`, `800000`: RouterOS rates in bits a second. */
export function bitsOf(text: string | undefined): number | null {
    const found = /^(\d+(?:\.\d+)?)([kMG]?)$/.exec((text ?? "").trim());
    if (!found) return null;
    const scale = found[2] === "G" ? 1e9 : found[2] === "M" ? 1e6 : found[2] === "k" ? 1e3 : 1;
    return Math.round(Number(found[1]) * scale);
}

/** `up/down` as a pair of bit rates; null for a pair it cannot read. */
function pairOf(text: string | undefined): [number, number] | null {
    const parts = (text ?? "").split("/");
    if (parts.length !== 2) return null;
    const first = bitsOf(parts[0]);
    const second = bitsOf(parts[1]);
    return first === null || second === null ? null : [first, second];
}

/** A bit rate as people read it: `940 kbps`, `25 Mbps`, `1.2 Gbps`. */
export function formatRate(bits: number | null): string {
    if (bits === null) return "-";
    const [value, unit] =
        bits >= 1e9
            ? [bits / 1e9, "Gbps"]
            : bits >= 1e6
              ? [bits / 1e6, "Mbps"]
              : [bits / 1e3, "kbps"];
    return `${value >= 100 || Number.isInteger(value) ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

function scheduleOf(time: string | undefined): QueueRow["schedule"] {
    const parsed = parseFirewallTime(time);
    // Every day, all day, is the router's way of saying there is no schedule.
    if (!parsed || (parsed.from === 0 && parsed.to >= 86_399 && parsed.days.length === 7))
        return null;
    return {
        days: [...parsed.days],
        from: clockText(parsed.from).slice(0, 5),
        to: clockText(parsed.to).slice(0, 5)
    };
}

/** Every simple queue on the router, ours, the Clients screen's and the operator's. */
export function readQueues(records: readonly Readonly<Record<string, string>>[]): QueueRow[] {
    const rows: QueueRow[] = [];
    for (const record of records) {
        const key = ownedKey(record);
        const kind: QueueKind = key?.startsWith(smartKey(""))
            ? "smart"
            : key?.startsWith(customKey(""))
              ? "custom"
              : key?.startsWith(CLIENT_PREFIX)
                ? "client"
                : "other";
        const id =
            kind === "smart"
                ? key!.slice(smartKey("").length)
                : kind === "custom"
                  ? key!.slice(customKey("").length)
                  : kind === "client"
                    ? key!.slice(CLIENT_PREFIX.length)
                    : (record[".id"] ?? record.name ?? "");
        const max = pairOf(record["max-limit"]);
        const at = pairOf(record["limit-at"]);
        const burstLimit = pairOf(record["burst-limit"]);
        const burstTime = (record["burst-time"] ?? "").split("/")[0]!.replace(/s$/, "");
        const rate = pairOf(record.rate);
        // An interface target counts the internet's side as "upload": swap to the
        // device order (up first) so the row always reads download, upload.
        const flip = kind === "smart";
        const pair = (value: [number, number] | null): [number | null, number | null] =>
            value === null ? [null, null] : flip ? [value[0], value[1]] : [value[1], value[0]];
        const [maxDown, maxUp] = pair(max);
        const [atDown, atUp] = pair(at);
        const [liveDown, liveUp] = pair(rate);
        const typed = (record.queue ?? "").split("/")[0];
        rows.push({
            id,
            kind,
            name: record.name ?? "",
            targets: (record.target ?? "").split(",").filter(Boolean),
            mac: kind === "client" ? id : null,
            maxDown: zeroAsNull(maxDown),
            maxUp: zeroAsNull(maxUp),
            guaranteedDown: zeroAsNull(atDown),
            guaranteedUp: zeroAsNull(atUp),
            burst:
                burstLimit && burstLimit[0] + burstLimit[1] > 0 && Number(burstTime) > 0
                    ? {
                          down: flip ? burstLimit[0] : burstLimit[1],
                          up: flip ? burstLimit[1] : burstLimit[0],
                          seconds: Number(burstTime)
                      }
                    : null,
            schedule: scheduleOf(record.time),
            liveDown,
            liveUp,
            disabled: record.disabled === "true" || record.disabled === "yes",
            smart:
                kind === "smart"
                    ? (SMART_KINDS.find((one) => typeName(one) === typed) ?? null)
                    : null
        });
    }
    return rows;
}

function zeroAsNull(value: number | null): number | null {
    return value === null || value === 0 ? null : value;
}
