/**
 * A device step that sets something has to say what. "Set the option" with the
 * option and its value written beside the step used to save, publish and run as
 * a success while changing nothing - which is how Modo cine's step for the air
 * conditioner's display light was saved by Polar.
 */

import { describe, expect, it } from "vitest";
import * as nodes from "../../../../places/src/lib/automation-nodes";
import * as auto from "../../../../places/src/lib/automation-kinds";

const PLACE = "01a00de1-375f-7363-893f-cb9b60e91d6b";
const DEVICE = "01a0fd3f-eb36-71d1-b94b-446d6d6f0404";

describe("a device step that sets something", () => {
    it("is refused when the option sits beside the step instead of inside setting", () => {
        const parsed = nodes.deviceNodeConfig.safeParse({
            kind: "device",
            deviceId: DEVICE,
            do: "set-option",
            option: "light",
            on: false,
            placeId: PLACE
        });
        expect(parsed.success).toBe(false);
        expect(parsed.error?.issues[0]?.path).toEqual(["setting"]);
        expect(parsed.error?.issues[0]?.message).toContain('"set-option" needs setting');
    });

    it("is refused when its setting is for another action", () => {
        const parsed = nodes.deviceNodeConfig.safeParse({
            kind: "device",
            deviceId: DEVICE,
            do: "set-option",
            setting: { action: "set-fan", fan: "auto" },
            placeId: PLACE
        });
        expect(parsed.success).toBe(false);
    });

    it("saves the display light switched off, inside setting", () => {
        const parsed = nodes.deviceNodeConfig.safeParse({
            kind: "device",
            deviceId: DEVICE,
            do: "set-option",
            setting: { action: "set-option", option: "light", on: false },
            placeId: PLACE
        });
        expect(parsed.success).toBe(true);
    });

    it("leaves steps that set nothing alone", () => {
        expect(
            nodes.deviceNodeConfig.safeParse({ kind: "device", deviceId: DEVICE, do: "turn-off", placeId: PLACE })
                .success
        ).toBe(true);
        expect(auto.settingMissing({ do: "backlight-off" })).toBe(false);
    });
});
