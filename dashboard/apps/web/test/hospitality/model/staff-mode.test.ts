/** Who is serving on a shared device: what each venue mode asks for. */

import { describe, expect, it } from "vitest";
import { asksAfterSend, asksPin, asksWho, readStaffMode, takeOverInput } from "@polaris-app/hospitality/src/model/staff-mode";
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

    it("asks again after each Send in tap and pin modes, never in a shift", () => {
        expect(["none", "tap", "pin", "shift"].map((m) => asksAfterSend(m as "none"))).toEqual([false, true, true, false]);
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
