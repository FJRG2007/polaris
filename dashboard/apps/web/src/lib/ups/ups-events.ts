/**
 * The UPS event log's vocabulary and the rules that raise it, as pure
 * functions over two readings so a test can hold them.
 *
 * Every NUT status flag that rises is one event (`OB` is ONBATT, `TRIM` is
 * TRIM, ...), plus what is not a flag: a finished self-test, the UPS going
 * quiet (COMMBAD, then NOCOMM after a few minutes), answering again
 * (COMMOK), and the shutdown Polaris itself sent. NOPARENT is not here: it is
 * upsmon losing its own parent process, and Polaris runs no upsmon.
 */

import { z } from "zod";

export const UPS_EVENT_KINDS = [
    "ONLINE",
    "ONBATT",
    "LOWBATT",
    "REPLBATT",
    "FSD",
    "CAL",
    "TRIM",
    "BOOST",
    "OFF",
    "OVERLOAD",
    "BYPASS",
    "COMMOK",
    "COMMBAD",
    "NOCOMM",
    "SHUTDOWN",
    "TEST"
] as const;
export type UpsEventKind = (typeof UPS_EVENT_KINDS)[number];
export const upsEventKindSchema = z.enum(UPS_EVENT_KINDS);

/** How loud each kind is, for the log's chips and the notification level. */
export const UPS_EVENT_TONE: Record<UpsEventKind, "danger" | "warning" | "success" | "neutral"> = {
    ONLINE: "success",
    ONBATT: "warning",
    LOWBATT: "danger",
    REPLBATT: "warning",
    FSD: "danger",
    CAL: "neutral",
    TRIM: "neutral",
    BOOST: "neutral",
    OFF: "danger",
    OVERLOAD: "danger",
    BYPASS: "warning",
    COMMOK: "success",
    COMMBAD: "warning",
    NOCOMM: "danger",
    SHUTDOWN: "danger",
    TEST: "neutral"
};

/** The kinds that notify on a UPS nobody has changed the choice of. */
export const DEFAULT_NOTIFY_KINDS: readonly UpsEventKind[] = [
    "ONBATT",
    "LOWBATT",
    "ONLINE",
    "REPLBATT",
    "TEST",
    "COMMBAD",
    "FSD",
    "SHUTDOWN",
    "OVERLOAD"
];

/** The status flag behind each flag-raised kind. */
const FLAG_KIND: Record<string, UpsEventKind> = {
    OB: "ONBATT",
    LB: "LOWBATT",
    RB: "REPLBATT",
    FSD: "FSD",
    CAL: "CAL",
    TRIM: "TRIM",
    BOOST: "BOOST",
    OFF: "OFF",
    OVER: "OVERLOAD",
    BYPASS: "BYPASS"
};

/** What a first reading raises: only what needs somebody now. */
const URGENT: ReadonlySet<UpsEventKind> = new Set([
    "ONBATT",
    "LOWBATT",
    "REPLBATT",
    "FSD",
    "OVERLOAD",
    "OFF"
]);

/** `ups.status` as a sorted set of upper-case flags, stored as one string. */
export function normalizeFlags(raw: string | null | undefined): string {
    return [
        ...new Set(
            (raw ?? "")
                .toUpperCase()
                .split(/\s+/)
                .filter((flag) => /^[A-Z]{1,12}$/.test(flag))
        )
    ]
        .sort()
        .join(" ");
}

/**
 * The events between the flags last seen and now. A flag that rises is its
 * event; OB falling while OL is up is ONLINE. With nothing seen before, only
 * the urgent kinds are raised, never "back online".
 */
export function flagEvents(before: string | null, now: string): UpsEventKind[] {
    const was = new Set((before ?? "").split(" ").filter(Boolean));
    const is = new Set(now.split(" ").filter(Boolean));
    const events: UpsEventKind[] = [];
    for (const [flag, kind] of Object.entries(FLAG_KIND)) {
        if (is.has(flag) && !was.has(flag) && (before !== null || URGENT.has(kind)))
            events.push(kind);
    }
    if (before !== null && was.has("OB") && !is.has("OB") && is.has("OL")) events.push("ONLINE");
    return events;
}

/**
 * How long a UPS stays on battery before anybody is told. Mains that drop for
 * a few seconds - a breaker, a generator switching over, a flicker the UPS
 * rode out - are logged as ONBATT and ONLINE but tell nobody.
 */
export const ONBATT_NOTIFY_AFTER_MS = 60_000;

/**
 * Whether this pass tells anybody about going on battery, and whether it keeps
 * the "back online" that closes a blip nobody was told about to the log.
 * `heldAt` is when the ONBATT not told yet happened; `urgent` is anything in
 * the same pass that cannot wait (low battery, a shutdown), which tells it
 * at once.
 */
export function onBatteryNotice(input: {
    heldAt: number | null;
    kinds: readonly UpsEventKind[];
    onBattery: boolean;
    urgent: boolean;
    now: number;
}): { heldAt: number | null; notify: boolean; quietOnline: boolean } {
    const { heldAt, kinds, onBattery, urgent, now } = input;
    if (kinds.includes("ONBATT")) {
        return urgent
            ? { heldAt: null, notify: true, quietOnline: false }
            : { heldAt: now, notify: false, quietOnline: false };
    }
    if (heldAt === null) return { heldAt: null, notify: false, quietOnline: false };
    if (urgent || now - heldAt >= ONBATT_NOTIFY_AFTER_MS) {
        return { heldAt: null, notify: true, quietOnline: false };
    }
    if (!onBattery || kinds.includes("ONLINE")) {
        return { heldAt: null, notify: false, quietOnline: true };
    }
    return { heldAt, notify: false, quietOnline: false };
}

/** How long a UPS may stay quiet before COMMBAD becomes NOCOMM. */
export const NOCOMM_AFTER_MS = 5 * 60_000;

/**
 * What a pass that could or could not read the UPS adds to the log, and the
 * new `commLostAt`. `nocommLogged` is whether this outage already has its
 * NOCOMM, so a long one is logged once.
 */
export function commEvents(
    commLostAt: Date | null,
    reachable: boolean,
    now: number,
    nocommLogged: boolean
): { events: UpsEventKind[]; commLostAt: Date | null } {
    if (reachable) return { events: commLostAt ? ["COMMOK"] : [], commLostAt: null };
    if (!commLostAt) return { events: ["COMMBAD"], commLostAt: new Date(now) };
    const late = now - commLostAt.getTime() >= NOCOMM_AFTER_MS && !nocommLogged;
    return { events: late ? ["NOCOMM"] : [], commLostAt };
}

/**
 * How long a UPS may stay unreadable before anybody is told. Restarting the
 * machine daemon (every update recreates it) or the UPS driver leaves the UPS
 * unreadable for about a minute: the daemon comes up, starts the driver, and
 * the driver needs its first reading; a driver that stalls is given 45 s and
 * then 30 s before its first retry. Three minutes covers all of that with room
 * to spare and still tells before COMMBAD becomes NOCOMM.
 */
export const COMMBAD_NOTIFY_AFTER_MS = 3 * 60_000;

/** What one pass learned about a UPS: read, not read, or not asked because
 *  the machine daemon itself is down or too old to say. */
export type CommPass = "read" | "unread" | "daemonDown";

/**
 * Whether this pass tells anybody that the UPS was lost or is back, and when
 * the loss is due to be told. Persisted beside `commLostAt`, so a restart in
 * the middle neither drops a real outage nor tells it twice.
 *
 * `noticeAt` is set while an outage is held and cleared once it is told, so an
 * outage with `commLostAt` and no `noticeAt` was told and its end is told too.
 * A pass that could not ask the daemon says nothing about the UPS and pushes
 * the notice back: a daemon being restarted is not the UPS failing.
 */
export function commNotice(input: {
    commLostAt: Date | null;
    noticeAt: Date | null;
    pass: CommPass;
    now: number;
}): { noticeAt: Date | null; tellLost: boolean; tellBack: boolean } {
    const { commLostAt, noticeAt, pass, now } = input;
    if (pass === "read") {
        const told = commLostAt !== null && noticeAt === null;
        return { noticeAt: null, tellLost: false, tellBack: told };
    }
    if (pass === "daemonDown") {
        if (commLostAt === null || noticeAt === null) {
            return { noticeAt, tellLost: false, tellBack: false };
        }
        const later = Math.max(noticeAt.getTime(), now + COMMBAD_NOTIFY_AFTER_MS);
        return { noticeAt: new Date(later), tellLost: false, tellBack: false };
    }
    if (commLostAt === null) {
        const due = new Date(now + COMMBAD_NOTIFY_AFTER_MS);
        return { noticeAt: due, tellLost: false, tellBack: false };
    }
    if (noticeAt !== null && now >= noticeAt.getTime()) {
        return { noticeAt: null, tellLost: true, tellBack: false };
    }
    return { noticeAt, tellLost: false, tellBack: false };
}

/** The notification and automation event each kind is told as. */
export const KIND_NOTICE = {
    ONLINE: "ups.online",
    ONBATT: "ups.onBattery",
    LOWBATT: "ups.lowBattery",
    REPLBATT: "ups.replaceBattery",
    TEST: "ups.test",
    FSD: "ups.shutdown",
    SHUTDOWN: "ups.shutdown",
    OVERLOAD: "ups.overload",
    COMMBAD: "ups.commLost",
    NOCOMM: "ups.commLost",
    COMMOK: "ups.commRestored",
    CAL: "ups.powerIssue",
    TRIM: "ups.powerIssue",
    BOOST: "ups.powerIssue",
    OFF: "ups.powerIssue",
    BYPASS: "ups.powerIssue"
} as const satisfies Record<UpsEventKind, string>;
export type UpsNoticeEvent = (typeof KIND_NOTICE)[UpsEventKind];

/** The event log's filters, as a route reads them from the query. */
export const upsEventQuerySchema = z.object({
    kinds: z
        .string()
        .optional()
        .transform((raw) => (raw ? raw.split(",") : []))
        .pipe(z.array(upsEventKindSchema).max(UPS_EVENT_KINDS.length)),
    state: z.enum(["all", "open", "acknowledged"]).catch("all"),
    days: z.coerce.number().int().min(1).max(365).catch(30),
    before: z.string().datetime().optional().catch(undefined)
});
export type UpsEventQuery = z.infer<typeof upsEventQuerySchema>;
