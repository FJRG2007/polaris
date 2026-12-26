/**
 * A wall switch's backlight from an automation: only a unit with a backlight
 * is offered it, the device service accepts what it sends, and the node config
 * the assistant reads names it.
 */

import { zodSchema } from "ai";
import { describe, expect, it } from "vitest";
import * as auto from "@polaris-app/places/src/lib/automation-kinds";
import * as nodes from "@polaris-app/places/src/lib/automation-nodes";
import { commandIssue } from "@polaris-app/places/src/lib/device-kinds";

const settings = (...indicators: ("off" | "on" | "status" | "position")[]) => ({
    powerOn: null,
    indicator: null,
    childLock: null,
    countdown: null,
    indicators
});

describe("the backlight steps", () => {
    it("are offered only to a switch or socket with a backlight", () => {
        expect(auto.stepActionsFor("switch", settings("off", "on"))).toContain("backlight-off");
        expect(auto.stepActionsFor("outlet", settings("off", "status"))).toContain("backlight-on");
        expect(auto.stepActionsFor("switch", settings())).not.toContain("backlight-off");
        expect(auto.stepActionsFor("switch")).not.toContain("backlight-off");
        expect(auto.stepActionsFor("light", settings("off", "on"))).not.toContain("backlight-off");
    });

    it("pass the step schema with no setting", () => {
        const step = { id: "abcd1", kind: "device", deviceId: "a", do: "backlight-off" };
        expect(auto.actionSchema.safeParse(step).success).toBe(true);
    });

    it("send a mode the device service accepts", () => {
        expect(auto.backlightMode("backlight-off", ["off", "on"])).toBe("off");
        expect(auto.backlightMode("backlight-on", ["off", "on"])).toBe("on");
        expect(auto.backlightMode("backlight-on", ["off", "status", "position"])).toBe("status");
        const target = { kind: "switch", climate: null, air: null };
        const command = { action: "set-option", setting: "indicator", value: "on" } as const;
        expect(
            commandIssue({ ...target, switchSettings: settings("off", "on") }, command)
        ).toBeNull();
        expect(commandIssue({ ...target, switchSettings: settings() }, command)).not.toBeNull();
    });

    it("are named in the node config the assistant reads", async () => {
        const schema = JSON.stringify(await zodSchema(nodes.stepNodeConfig("device")).jsonSchema);
        expect(schema).toContain('"backlight-on"');
        expect(schema).toContain('"backlight-off"');
        expect(schema).toContain("indicator light");
    });
});
