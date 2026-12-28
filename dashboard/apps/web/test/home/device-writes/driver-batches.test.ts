import { beforeEach, describe, expect, it, vi } from "vitest";

const { callService, dynetExchange } = vi.hoisted(() => ({
    callService: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
    dynetExchange: vi.fn<(...args: unknown[]) => Promise<unknown[]>>(async () => [])
}));

vi.mock("../../../../places/src/lib/integrations/home-assistant-api", async (original) => ({
    ...(await original<object>()),
    callService
}));
vi.mock("../../../../places/src/lib/integrations/dynet-link", () => ({ dynetExchange }));

import { hueBatchUpdate } from "../../../../places/src/lib/drivers/hue-light";
import { tuyaBatch } from "../../../../places/src/lib/drivers/tuya-vocabulary";
import { shellyLightBatch } from "../../../../places/src/lib/drivers/shelly-light";
import { homeAssistantDriver } from "../../../../places/src/lib/drivers/home-assistant";
import { DriverError, type DeviceWrite } from "../../../../places/src/lib/drivers/contract";
import { philipsDynaliteDriver } from "../../../../places/src/lib/drivers/philips-dynalite";

const HOME = { url: "homeassistant.local", token: "long-lived-token-0123456789" };
const write = (externalId: string, action: string, command?: object): DeviceWrite => ({
    device: { externalId, kind: "light" },
    action: action as DeviceWrite["action"],
    ...(command ? { command: { action, ...command } as DeviceWrite["command"] } : {})
});
const statuses = (results: PromiseSettledResult<void>[]) => results.map((each) => each.status);

beforeEach(() => {
    callService.mockClear();
    callService.mockImplementation(async () => undefined);
    dynetExchange.mockClear();
});

describe("one body per light", () => {
    it("merges a Hue light's writes, a color replacing a white", () => {
        const body = hueBatchUpdate([
            write("a", "turn-on"),
            write("a", "set-color-temp", { kelvin: 3000 }),
            write("a", "set-brightness", { level: 40 }),
            write("a", "set-color", { hue: 10, saturation: 90 })
        ]);
        expect(body.on).toEqual({ on: true });
        expect(body.dimming).toEqual({ brightness: 40 });
        expect(body.color).toBeDefined();
        expect(body.color_temperature).toBeUndefined();
    });

    it("merges a Shelly channel's light writes", () => {
        const commands = [
            { action: "set-brightness", level: 20 },
            { action: "set-brightness", level: 70 }
        ] as const;
        expect(shellyLightBatch("light:0", commands)).toEqual({
            rpc: { id: 0, on: true, brightness: 70 }
        });
        expect(shellyLightBatch("light/0", commands)).toEqual({
            path: "/light/0?turn=on&brightness=70"
        });
    });
});

describe("a Tuya unit", () => {
    it("takes its gangs' data points in one list, a bad write failing alone", async () => {
        const send = vi.fn(async () => undefined);
        const results = await tuyaBatch(
            [write("u#1", "turn-on"), write("u#2", "turn-off"), write("u#3", "lock")],
            async (each) => {
                if (each.action === "lock") throw new Error("cannot");
                return {
                    deviceId: "u",
                    commands: [
                        {
                            code: `switch_${each.device.externalId.split("#")[1]}`,
                            value: each.action === "turn-on"
                        }
                    ]
                };
            },
            send
        );
        expect(send).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledWith("u", [
            { code: "switch_1", value: true },
            { code: "switch_2", value: false }
        ]);
        expect(statuses(results)).toEqual(["fulfilled", "fulfilled", "rejected"]);
    });
});

describe("Home Assistant", () => {
    const send = (writes: DeviceWrite[]) => homeAssistantDriver.batching!.send!(HOME, writes);

    it("calls once for lights told the same thing", async () => {
        await send([
            write("light.one", "turn-on"),
            write("light.one", "set-brightness", { level: 50 }),
            write("light.two", "set-brightness", { level: 50 })
        ]);
        expect(callService).toHaveBeenCalledTimes(1);
        expect(callService.mock.calls[0]!.slice(1)).toEqual([
            "light",
            "turn_on",
            ["light.one", "light.two"],
            { brightness_pct: 50 }
        ]);
    });

    it("asks one by one when the shared call is refused", async () => {
        callService.mockImplementation(async (...args) => {
            const entity = args[3];
            if (Array.isArray(entity) || entity === "light.bad")
                throw new DriverError("no", "refused");
        });
        const results = await send([
            write("light.bad", "turn-off"),
            write("light.good", "turn-off")
        ]);
        expect(statuses(results)).toEqual(["rejected", "fulfilled"]);
        expect(callService).toHaveBeenCalledTimes(3);
    });
});

describe("a Dynalite gateway", () => {
    it("selects every area in one exchange, the last word per area", async () => {
        const results = await philipsDynaliteDriver.batching!.send!(
            { host: "192.168.1.20", areas: "2,3" },
            [
                write("area-2", "turn-on"),
                write("area-3", "turn-on"),
                write("area-2", "turn-off"),
                write("area-9", "turn-on")
            ]
        );
        expect(dynetExchange).toHaveBeenCalledTimes(1);
        expect(dynetExchange.mock.calls[0]![2]).toHaveLength(2);
        expect(statuses(results)).toEqual(["fulfilled", "fulfilled", "fulfilled", "rejected"]);
    });
});
