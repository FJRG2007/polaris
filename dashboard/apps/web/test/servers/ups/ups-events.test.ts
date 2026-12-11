/**
 * The UPS event log between two readings: a driver that drops and comes back
 * raises only COMMBAD/COMMOK, and a short trip on battery is logged without
 * telling anybody.
 */

import { describe, expect, it } from "vitest";
import * as events from "@/lib/ups/ups-events";

const T0 = 1_700_000_000_000;
const TICK = 30_000;

type Pass = { flags: string; urgent?: boolean };

/** Runs the watcher's passes, one per tick, and says what each one told. */
function run(passes: Pass[], start: string | null = "OL") {
    let before = start;
    let heldAt: number | null = null;
    return passes.map((pass, i) => {
        const now = T0 + i * TICK;
        const flags = events.normalizeFlags(pass.flags);
        const kinds = events.flagEvents(before, flags);
        const notice = events.onBatteryNotice({
            heldAt,
            kinds,
            onBattery: flags.split(" ").includes("OB"),
            urgent: pass.urgent ?? false,
            now
        });
        heldAt = notice.heldAt;
        before = flags;
        const told = kinds.filter(
            (kind) =>
                !(kind === "ONBATT" && !notice.notify) &&
                !(kind === "ONLINE" && notice.quietOnline)
        );
        if (notice.notify && !kinds.includes("ONBATT")) told.unshift("ONBATT");
        return { logged: kinds, told };
    });
}

describe("a driver restart", () => {
    it("logs only losing and regaining the UPS, never a power event", () => {
        // While the UPS cannot be read the flags stay as last seen, so the
        // first reading after the driver comes back compares against them.
        const lost = events.commEvents(null, false, T0, false);
        expect(lost.events).toEqual(["COMMBAD"]);
        const back = events.commEvents(lost.commLostAt, true, T0 + TICK, false);
        expect(back.events).toEqual(["COMMOK"]);
        expect(events.flagEvents("OL", events.normalizeFlags("OL"))).toEqual([]);
        expect(events.flagEvents("CHRG OL", events.normalizeFlags("OL CHRG"))).toEqual([]);
    });

    it("reports a real return to the mains that happened while it was down", () => {
        expect(events.flagEvents("OB", events.normalizeFlags("OL"))).toEqual(["ONLINE"]);
    });
});

describe("a short trip on battery", () => {
    it("is logged but tells nobody when the mains come back within the delay", () => {
        const passes = run([{ flags: "OL" }, { flags: "OB" }, { flags: "OL" }]);
        expect(passes[1]).toEqual({ logged: ["ONBATT"], told: [] });
        expect(passes[2]).toEqual({ logged: ["ONLINE"], told: [] });
    });

    it("tells both sides of an outage that outlasts the delay", () => {
        const passes = run([
            { flags: "OL" },
            { flags: "OB" },
            { flags: "OB" },
            { flags: "OB" },
            { flags: "OL" }
        ]);
        expect(passes.map((pass) => pass.told)).toEqual([[], [], [], ["ONBATT"], ["ONLINE"]]);
        expect(passes.flatMap((pass) => pass.logged)).toEqual(["ONBATT", "ONLINE"]);
    });

    it("tells going on battery at once when something urgent comes with it", () => {
        const passes = run([{ flags: "OL" }, { flags: "OB LB", urgent: true }]);
        expect(passes[1]?.told).toEqual(["ONBATT", "LOWBATT"]);
    });

    it("tells a held trip at once when a later pass turns urgent", () => {
        const passes = run([{ flags: "OB" }, { flags: "OB LB", urgent: true }], "OL");
        expect(passes[0]?.told).toEqual([]);
        expect(passes[1]?.told).toEqual(["ONBATT", "LOWBATT"]);
    });

    it("tells a trip still on battery when the UPS answers again past the delay", () => {
        const notice = events.onBatteryNotice({
            heldAt: T0,
            kinds: [],
            onBattery: true,
            urgent: false,
            now: T0 + events.ONBATT_NOTIFY_AFTER_MS + 5 * 60_000
        });
        expect(notice).toEqual({ heldAt: null, notify: true, quietOnline: false });
    });

    it("never quiets a return to the mains it did not hold anything for", () => {
        const notice = events.onBatteryNotice({
            heldAt: null,
            kinds: ["ONLINE"],
            onBattery: false,
            urgent: false,
            now: T0
        });
        expect(notice).toEqual({ heldAt: null, notify: false, quietOnline: false });
    });
});

type Stored = { commLostAt: Date | null; noticeAt: Date | null };

/**
 * Runs the watcher's passes over what the database holds, one per tick, the
 * way the service does: the log from `commEvents`, the notice from
 * `commNotice`, both written back before the next pass reads them.
 */
function watch(passes: events.CommPass[], stored: Stored = { commLostAt: null, noticeAt: null }) {
    const row = { ...stored };
    const told: { at: number; kind: "COMMBAD" | "COMMOK" }[] = [];
    const logged: events.UpsEventKind[] = [];
    passes.forEach((pass, i) => {
        const now = T0 + i * TICK;
        const notice = events.commNotice({ ...row, pass, now });
        if (pass !== "daemonDown") {
            const comm = events.commEvents(row.commLostAt, pass === "read", now, false);
            logged.push(...comm.events);
            if (notice.tellBack) told.push({ at: now, kind: "COMMOK" });
            row.commLostAt = comm.commLostAt;
        }
        if (notice.tellLost) told.push({ at: now, kind: "COMMBAD" });
        row.noticeAt = notice.noticeAt;
    });
    return { row, told, logged };
}

describe("losing the UPS for a moment", () => {
    it("logs a blip shorter than the grace but tells nobody either side of it", () => {
        const result = watch(["read", "unread", "unread", "read"]);
        expect(result.logged).toEqual(["COMMBAD", "COMMOK"]);
        expect(result.told).toEqual([]);
        expect(result.row).toEqual({ commLostAt: null, noticeAt: null });
    });

    it("tells a real outage once, after the grace, and then its end", () => {
        const ticks = events.COMMBAD_NOTIFY_AFTER_MS / TICK;
        const unread = Array.from({ length: ticks + 4 }, () => "unread" as const);
        const result = watch(["read", ...unread, "read"]);
        expect(result.told).toEqual([
            { at: T0 + (1 + ticks) * TICK, kind: "COMMBAD" },
            { at: T0 + (ticks + 5) * TICK, kind: "COMMOK" }
        ]);
        expect(result.logged).toEqual(["COMMBAD", "COMMOK"]);
    });

    it("never treats the machine daemon being restarted as the UPS failing", () => {
        const down = Array.from({ length: 10 }, () => "daemonDown" as const);
        const result = watch(["read", ...down, "read"]);
        expect(result.logged).toEqual([]);
        expect(result.told).toEqual([]);
    });

    it("pushes a held notice back while the daemon is down, so its return is not told", () => {
        // The driver went quiet, then the daemon itself was recreated: once it
        // is back the driver still needs its first reading.
        const down = Array.from({ length: 6 }, () => "daemonDown" as const);
        const result = watch(["unread", ...down, "unread", "unread", "read"]);
        expect(result.told).toEqual([]);
        expect(result.logged).toEqual(["COMMBAD", "COMMOK"]);
    });

    it("still tells an outage the daemon stays up for, after the grace", () => {
        const notice = events.commNotice({
            commLostAt: new Date(T0),
            noticeAt: new Date(T0 + events.COMMBAD_NOTIFY_AFTER_MS),
            pass: "daemonDown",
            now: T0 + TICK
        });
        expect(notice.noticeAt?.getTime()).toBe(T0 + TICK + events.COMMBAD_NOTIFY_AFTER_MS);
        expect(notice.tellLost).toBe(false);
    });
});

describe("a dashboard restart in the middle of an outage", () => {
    it("keeps the held notice, so the outage is still told once it is due", () => {
        const first = watch(["unread", "unread"]);
        expect(first.told).toEqual([]);
        // The next process starts from what the first one stored.
        const due = events.commNotice({
            ...first.row,
            pass: "unread",
            now: (first.row.noticeAt as Date).getTime()
        });
        expect(due).toEqual({ noticeAt: null, tellLost: true, tellBack: false });
    });

    it("does not tell an outage twice once it was told", () => {
        const ticks = events.COMMBAD_NOTIFY_AFTER_MS / TICK;
        const unread = Array.from({ length: ticks + 1 }, () => "unread" as const);
        const first = watch(unread);
        expect(first.told.map((tell) => tell.kind)).toEqual(["COMMBAD"]);
        const again = watch(["unread", "unread", "read"], first.row);
        expect(again.told.map((tell) => tell.kind)).toEqual(["COMMOK"]);
    });

    it("tells the end of an outage that was in progress before this change", () => {
        // A row from before the column existed: lost, and no notice held.
        const legacy = { commLostAt: new Date(T0 - 60 * 60_000), noticeAt: null };
        const result = watch(["unread", "read"], legacy);
        expect(result.told.map((tell) => tell.kind)).toEqual(["COMMOK"]);
    });
});
