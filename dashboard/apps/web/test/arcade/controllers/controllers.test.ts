/**
 * Controllers in Games: which family a browser's `Gamepad.id` is read as, and
 * how a player's remapping lands on the standard layout. The vendor and product
 * ids are those SDL_GameControllerDB records; the id strings are in the three
 * forms Chromium, Firefox and Safari write.
 */

import { describe, expect, it } from "vitest";
import {
    assignButton,
    buttonLabel,
    detectFamily,
    normalizePad,
    padName,
    resetFamily,
    sanitizeSettings,
    DEFAULT_SETTINGS
} from "../../../../arcade/src/lib/controllers/input";

function pad(id: string, pressed: number[] = [], fields: Record<string, unknown> = {}) {
    return {
        id,
        index: 0,
        connected: true,
        mapping: "standard",
        axes: [0, 0, 0, 0],
        buttons: Array.from({ length: 17 }, (_, i) => ({
            pressed: pressed.includes(i),
            value: pressed.includes(i) ? 1 : 0
        })),
        ...fields
    };
}

const PRO = "Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)";
const XBOX = "Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)";

describe("controller detection", () => {
    it.each([
        [XBOX, "xbox"],
        ["Xbox 360 Controller (XInput STANDARD GAMEPAD)", "xbox"],
        ["045e-02ea-Xbox One Controller", "xbox"],
        ["Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)", "playstation"],
        ["054c-0ce6-DualSense Wireless Controller", "playstation"],
        ["54c-5c4-Wireless Controller", "playstation"],
        ["DUALSHOCK 4 Wireless Controller Extended Gamepad", "playstation"],
        [PRO, "nintendo"],
        ["057e-2009-Pro Controller", "nintendo"],
        ["Pro Controller Extended Gamepad", "nintendo"],
        ["Joy-Con L+R (STANDARD GAMEPAD Vendor: 057e Product: 200e)", "nintendo"],
        ["Joy-Con (L) (STANDARD GAMEPAD Vendor: 057e Product: 2006)", "joycon"],
        ["057e-2007-Joy-Con (R)", "joycon"],
        ["8BitDo Pro Controller (Vendor: 2dc8 Product: 6003)", "generic"],
        ["USB Gamepad (Vendor: 0079 Product: 0011)", "generic"]
    ])("reads %s as %s", (id, family) => {
        expect(detectFamily(id)).toBe(family);
    });

    it("names a pad without the browser's codes", () => {
        expect(padName(XBOX)).toBe("Xbox Wireless Controller");
        expect(padName("054c-0ce6-DualSense Wireless Controller")).toBe(
            "DualSense Wireless Controller"
        );
    });

    it("confirms where each family does, with its own labels", () => {
        expect(normalizePad(pad(XBOX, [0])).actions.confirm).toBe(true);
        expect(normalizePad(pad(PRO, [1])).actions.confirm).toBe(true);
        expect(normalizePad(pad(PRO, [0])).actions.back).toBe(true);
        expect(buttonLabel("nintendo", 0)).toEqual({ kind: "text", text: "B" });
        expect(buttonLabel("playstation", 0)).toEqual({ kind: "shape", shape: "cross" });
    });
});

describe("remapping", () => {
    it("swaps two buttons, so no action is left without one", () => {
        const settings = assignButton(DEFAULT_SETTINGS, "xbox", 0, 2);
        expect(settings.families.xbox).toEqual({ "0": 2, "2": 0 });
        expect(normalizePad(pad(XBOX, [2]), settings).buttons[0]).toBe(1);
        expect(normalizePad(pad(XBOX, [0]), settings).buttons[2]).toBe(1);
        // Another family keeps its default
        expect(normalizePad(pad(PRO, [0]), settings).buttons[0]).toBe(1);
    });

    it("chains a second change and drops back to nothing when undone", () => {
        const once = assignButton(DEFAULT_SETTINGS, "xbox", 0, 2);
        const twice = assignButton(once, "xbox", 1, 2);
        expect(twice.families.xbox).toEqual({ "0": 1, "1": 2, "2": 0 });
        expect(assignButton(once, "xbox", 0, 0).families).toEqual({});
        expect(resetFamily(twice, "xbox").families).toEqual({});
    });

    it("never remaps the on-screen phone pad", () => {
        const settings = assignButton(DEFAULT_SETTINGS, "generic", 0, 1);
        const phone = pad("Phone", [1], { index: -1 });
        expect(normalizePad(phone, settings).buttons[0]).toBe(0);
    });

    it("keeps only well formed settings", () => {
        expect(
            sanitizeSettings({ families: { xbox: { "0": 2, "99": 1, "1": 40 }, other: {} } })
        ).toEqual({ families: { xbox: { "0": 2 } } });
        expect(sanitizeSettings(null)).toEqual({ families: {} });
    });
});
