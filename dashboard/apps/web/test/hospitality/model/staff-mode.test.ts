/** Who is serving on a shared device: what each venue mode asks for. */

import { describe, expect, it } from "vitest";
import {
    DEFAULT_STAFF_IDLE_SECONDS,
    STAFF_IDLE_MAX_SECONDS,
    STAFF_IDLE_MIN_SECONDS,
    asksAfterSend,
    asksPin,
    asksWho,
    idleExpired,
    readIdleSeconds,
    readStaffMode,
    signsOutAlone,
    staffGateInput,
    takeOverInput
} from "@polaris-app/hospitality/src/model/staff-mode";
import { venueInput } from "@polaris-app/hospitality/src/model/schemas";

describe("staff modes", () => {
    it("defaults to asking nobody, for any stored value it does not know", () => {
        expect(readStaffMode("tap")).toBe("tap");
        for (const raw of [null, undefined, "", "PIN", 3]) expect(readStaffMode(raw)).toBe("none");
        expect(asksWho("none")).toBe(false);
    });

    it("asks a PIN in the pin mode always, in a shift only of someone who has one, never on a tap", () => {
        expect([asksPin("tap", true), asksPin("pin", false), asksPin("pin", true), asksPin("shift", false), asksPin("shift", true)]).toEqual([false, true, true, false, true]);
    });

    it("asks again after each Send only when the venue opted in, and only in tap and pin modes", () => {
        const modes = ["none", "tap", "pin", "shift"] as const;
        expect(modes.map((m) => asksAfterSend(m, true))).toEqual([false, true, true, false]);
        expect(modes.map((m) => asksAfterSend(m, false))).toEqual([false, false, false, false]);
        expect(modes.map(signsOutAlone)).toEqual([false, true, true, false]);
    });

    it("reads a stored idle timeout total: the default for anything unusable, 0 is off, the rest clamped", () => {
        for (const raw of [null, undefined, "120", -5, 1.5, Number.NaN]) expect(readIdleSeconds(raw)).toBe(DEFAULT_STAFF_IDLE_SECONDS);
        expect(DEFAULT_STAFF_IDLE_SECONDS).toBe(120);
        expect(readIdleSeconds(0)).toBe(0);
        expect(readIdleSeconds(5)).toBe(STAFF_IDLE_MIN_SECONDS);
        expect(readIdleSeconds(300)).toBe(300);
        expect(readIdleSeconds(999999)).toBe(STAFF_IDLE_MAX_SECONDS);
    });

    it("gives the person up once the device sat untouched for the whole timeout, never when off", () => {
        const start = 1_000_000;
        expect(idleExpired(start, start + 119_999, 120)).toBe(false);
        expect(idleExpired(start, start + 120_000, 120)).toBe(true);
        expect(idleExpired(start, start + 10 ** 9, 0)).toBe(false);
    });

    it("validates a manager's gate choice", () => {
        const venueId = "0192f0e0-0000-7000-8000-000000000001";
        expect(staffGateInput.safeParse({ venueId, idleSeconds: 0, askAfterSend: false }).success).toBe(true);
        expect(staffGateInput.safeParse({ venueId, idleSeconds: 120, askAfterSend: true }).success).toBe(true);
        for (const idleSeconds of [5, 3601, 1.5, -1]) expect(staffGateInput.safeParse({ venueId, idleSeconds, askAfterSend: false }).success).toBe(false);
        expect(staffGateInput.safeParse({ venueId, idleSeconds: 120 }).success).toBe(false);
    });

    it("validates a take-over and the venue's mode", () => {
        expect(takeOverInput.safeParse({ staffId: "0192f0e0-0000-7000-8000-000000000001" }).success).toBe(true);
        expect(takeOverInput.safeParse({ staffId: "0192f0e0-0000-7000-8000-000000000001", pin: "12a4" }).success).toBe(false);
        expect(takeOverInput.safeParse({ staffId: "ana" }).success).toBe(false);
        const venue = { id: null, name: "Bar" };
        expect(venueInput.safeParse({ ...venue, staffMode: "shift" }).success).toBe(true);
        expect(venueInput.safeParse({ ...venue, staffMode: "badge" }).success).toBe(false);
        expect(venueInput.parse(venue).staffMode).toBeUndefined();
    });
});
