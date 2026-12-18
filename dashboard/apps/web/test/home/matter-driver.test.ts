/**
 * The Matter driver against a bridge made of the shapes it answers: what a
 * paired node lists as, what its presses write to the history and how that
 * history reads in both languages, what a command sends, and how a reconnect
 * keeps the same devices when the device comes back as a new node.
 *
 * No network: the bridge client is replaced.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MatterCommand, MatterPress } from "@polaris-app/places/src/lib/matter-devices";

const BRIDGE = { baseUrl: "http://bridge.test", username: "polaris", password: "fixture" };

let nodes: Map<number, { available: boolean; attributes: Record<string, unknown> }>;
let presses: MatterPress[];
let sent: { nodeId: number; endpointId: number; command: MatterCommand }[];
let commissioned: { code: string; address: string }[];
let forgotten: number[];

vi.mock("@polaris-app/places/src/lib/matter-bridge", () => ({
    matterBridge: async () => BRIDGE,
    readMatterNode: async (_bridge: unknown, nodeId: number) => nodes.get(nodeId) ?? null,
    readMatterPresses: async () => presses,
    sendMatterCommand: async (
        _bridge: unknown,
        nodeId: number,
        endpointId: number,
        command: MatterCommand
    ) => {
        sent.push({ nodeId, endpointId, command });
        return true;
    },
    commissionMatterDevice: async (_bridge: unknown, code: string, address: string) => {
        commissioned.push({ code, address });
        return 42;
    },
    forgetMatterNode: async (_bridge: unknown, nodeId: number) => {
        forgotten.push(nodeId);
    }
}));

const { matterDriver } = await import("@polaris-app/places/src/lib/drivers/matter");
const { withAddresses } = await import("@polaris-app/places/src/lib/driver-addresses");
const { describeEvent } = await import("@polaris-app/places/src/lib/device-kinds");
const { placesTIn } = await import("@polaris-app/places/src/lib/i18n");

const LAMP_AND_REMOTE = {
    "0/40/3": "Test Lamp",
    "0/40/5": "Desk",
    "1/29/0": [{ "0": 0x10d, "1": 1 }],
    "1/6/0": true,
    "1/8/0": 254,
    "2/29/0": [{ "0": 0x0f, "1": 1 }],
    "2/59/65532": 2 | 8 | 16,
    "3/29/0": [{ "0": 0x0f, "1": 1 }],
    "3/59/65532": 2
};

const press = (number: number, endpointId: number, event: number, count = 1): MatterPress => ({
    number,
    endpointId,
    event,
    count,
    at: Date.UTC(2026, 11, 18, 10, 0, number)
});

beforeEach(() => {
    nodes = new Map([[7, { available: true, attributes: LAMP_AND_REMOTE }]]);
    presses = [];
    sent = [];
    commissioned = [];
    forgotten = [];
});

describe("pairing", () => {
    it("joins a new device with its code and keeps the node, never the code", async () => {
        const kept = await matterDriver.verify({ code: "34970112332", host: "" });
        expect(commissioned).toEqual([{ code: "34970112332", address: "" }]);
        expect(kept).toEqual({ server: "local", nodeId: "42" });
    });

    it("only checks a node that is already paired", async () => {
        await expect(matterDriver.verify({ nodeId: "7" })).resolves.toBeUndefined();
        await expect(matterDriver.verify({ nodeId: "8" })).rejects.toThrow(
            "The Matter bridge did not answer for this device"
        );
        expect(commissioned).toEqual([]);
    });
});

describe("listing", () => {
    it("lists the lamp by endpoint and the remote by node, with its last press", async () => {
        presses = [press(1, 2, 6, 2), press(2, 2, 1), press(3, 3, 1)];
        const listed = await matterDriver.list({ nodeId: "7" });
        expect(listed.map((device) => [device.externalId, device.kind, device.state])).toEqual([
            ["7:1", "light", "on"],
            ["7", "remote", "unknown"]
        ]);
        expect(listed[1]?.value).toBe("button-2-short");
    });
});

describe("a remote's history", () => {
    it("writes one row per press, keyed by the device's counter, and skips a double's start", async () => {
        presses = [press(1, 2, 1), press(2, 2, 6, 2), press(3, 2, 2), press(4, 3, 1)];
        const history = await matterDriver.history!({ nodeId: "7" }, 50);
        expect(history.map((entry) => [entry.externalId, entry.action, entry.actor])).toEqual([
            ["7:2", "button-1-double", ""],
            ["7:3", "button-1-long", ""],
            ["7:4", "button-2-short", ""]
        ]);
        expect(history.every((entry) => entry.deviceExternalId === "7")).toBe(true);
    });

    it("reads each kind of press apart, in the reader's language", async () => {
        presses = [press(2, 2, 6, 2), press(3, 2, 2)];
        const history = await matterDriver.history!({ nodeId: "7" }, 50);
        const view = (action: string) => ({
            id: "e",
            deviceId: "d",
            deviceName: "Desk",
            action,
            actor: "",
            via: "button",
            outcome: "ok",
            note: "",
            at: ""
        });
        const [double, held] = history.map((entry) => view(entry.action));
        expect(describeEvent(double!)).toBe("Button 1 pressed twice on the device");
        expect(describeEvent(held!)).toBe("Button 1 held on the device");
        const es = placesTIn("es-ES");
        expect(describeEvent(double!, es)).toContain("Botón 1 pulsado dos veces");
    });
});

describe("commands", () => {
    it("switches a light on before a color, and refuses the remote", async () => {
        await matterDriver.act({ nodeId: "7" }, { externalId: "7:1", kind: "light" }, "set-color", {
            action: "set-color",
            hue: 120,
            saturation: 100
        } as never);
        expect(sent.map((each) => [each.endpointId, each.command.command])).toEqual([
            [1, "On"],
            [1, "MoveToHueAndSaturation"]
        ]);
        await expect(
            matterDriver.act({ nodeId: "7" }, { externalId: "7", kind: "remote" }, "turn-on")
        ).rejects.toThrow("A Matter remote cannot be told to do that");
    });

    it("takes a removed node off the fabric", async () => {
        await matterDriver.forget!({ nodeId: "7" });
        expect(forgotten).toEqual([7]);
    });
});

describe("a reconnect", () => {
    it("carries the same devices onto the node the device was paired again as", () => {
        const carry = matterDriver.carryIds!({ nodeId: "7" }, { nodeId: "42" });
        expect(carry?.("7:1")).toBe("42:1");
        expect(carry?.("7")).toBe("42");
        expect(carry?.("70:1")).toBeNull();
        expect(matterDriver.carryIds!({ nodeId: "7" }, { nodeId: "7" })).toBeNull();
        expect(matterDriver.carryIds!({}, { nodeId: "42" })).toBeNull();
    });

    it("still carries the same devices through the account layer's address wrapper", () => {
        // driverFor() in device-accounts.ts never hands out matterDriver itself,
        // only withAddresses(matterDriver) - a wrapper that forgot to forward
        // carryIds would pass this file's other test while leaving a real
        // reconnect unable to carry anything.
        const wrapped = withAddresses(matterDriver);
        const carry = wrapped.carryIds!({ nodeId: "7" }, { nodeId: "42" });
        expect(carry?.("7:1")).toBe("42:1");
        expect(carry?.("7")).toBe("42");
    });
});
