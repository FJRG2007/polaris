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
