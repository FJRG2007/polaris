/**
 * Lights kept in sync follow each other in either direction, and never chase
 * each other round in a circle.
 *
 * Two lights are stood in for by an in-memory pair: a command sent to one
 * changes its row, and the change it causes is fed back through the same entry
 * point a real sync read uses - which is exactly what would loop.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceView } from "@polaris-app/places/src/lib/device-kinds";
import type { LightSettings } from "@polaris-app/places/src/lib/light-kinds";

const lamps = new Map<string, DeviceView>();
const sent: { id: string; action: string; command?: unknown; options: unknown }[] = [];

vi.mock("@polaris/db", () => ({
    prisma: {
        placeLabel: {
            findMany: async () => [
                { devices: [...lamps.keys()].map((deviceId) => ({ deviceId })) }
            ]
        }
    }
}));

/** A lamp told something becomes what it was told, as a real one does. */
function apply(view: DeviceView, action: string, command: any): DeviceView {
    const light = view.light as LightSettings;
    if (action === "turn-on") return { ...view, state: "on" };
    if (action === "turn-off") return { ...view, state: "off" };
    if (action === "set-brightness")
        return { ...view, light: { ...light, brightness: { level: command.level } } };
    return view;
}

vi.mock("@polaris-app/places/src/lib/devices", () => ({
    getDevices: async (_install: string, ids: string[]) =>
        ids.flatMap((id) => (lamps.has(id) ? [lamps.get(id)!] : [])),
    actOnDevice: async (
        _install: string,
        id: string,
        action: string,
        _actor: string,
        command: unknown,
        options: unknown
    ) => {
        sent.push({ id, action, command, options });
        const next = apply(lamps.get(id)!, action, command);
        lamps.set(id, next);
        return next;
    }
}));

import { echoes, mirrorChange } from "@polaris-app/places/src/lib/light-sync";
import {
    EchoLedger,
    ECHO_WINDOW_MS,
    lightChange,
    mirrorSteps
} from "@polaris-app/places/src/lib/light-group-kinds";

const SETTINGS: LightSettings = {
    brightness: { level: 50 },
    temperature: null,
    color: null
};

function lamp(id: string, state: string, level = 50): DeviceView {
    return {
        id,
        name: `Lamp ${id}`,
        kind: "light",
        state,
        online: true,
        controllable: true,
        accountId: "acct",
        gone: null,
        light: { ...SETTINGS, brightness: { level } }
    } as unknown as DeviceView;
}

/** What `actOnDevice` hands `mirrorChange` for a press on `id`. */
async function press(id: string, to: DeviceView, now = 1_000) {
    const before = lamps.get(id)!;
    lamps.set(id, to);
    return mirrorChange("install", before, to, now);
}

beforeEach(() => {
    lamps.clear();
    sent.length = 0;
    echoes.clear();
    lamps.set("salon", lamp("salon", "off"));
    lamps.set("cocina", lamp("cocina", "off"));
});

describe("lights kept in sync", () => {
    it("turns the other on when one is turned on", async () => {
        const followed = await press("salon", lamp("salon", "on"));
        expect(followed).toEqual(["cocina"]);
        expect(lamps.get("cocina")!.state).toBe("on");
    });

    it("works the other way round", async () => {
        lamps.set("salon", lamp("salon", "on"));
        lamps.set("cocina", lamp("cocina", "on"));
        await press("cocina", lamp("cocina", "off"));
        expect(lamps.get("salon")!.state).toBe("off");
    });

    it("carries a brightness change, and the follower is not mirrored again", async () => {
        lamps.set("salon", lamp("salon", "on", 50));
        lamps.set("cocina", lamp("cocina", "on", 50));
        await press("salon", lamp("salon", "on", 20));
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({
            id: "cocina",
            action: "set-brightness",
            command: { action: "set-brightness", level: 20 },
            options: { mirror: false }
        });
    });

    it("does not loop: the change a copy causes is recognized as ours", async () => {
        await press("salon", lamp("salon", "on"));
        expect(sent).toHaveLength(1);
        // The kitchen light now reports the change we caused. Read back through the
        // same door a real sync uses, it must not be copied to the living room.
        const reported = await mirrorChange(
            "install",
            lamp("cocina", "off"),
            lamp("cocina", "on"),
            1_500
        );
        expect(reported).toEqual([]);
        expect(sent).toHaveLength(1);
    });

    it("does not loop even with no memory of what was sent: it compares to the target first", async () => {
        await press("salon", lamp("salon", "on"));
        echoes.clear();
        const reported = await mirrorChange(
            "install",
            lamp("cocina", "off"),
            lamp("cocina", "on"),
            1_500
        );
        // The living room is already on, so there is nothing to send it.
        expect(reported).toEqual([]);
        expect(sent).toHaveLength(1);
    });

    it("hears a person who really changes the follower inside the window", async () => {
        await press("salon", lamp("salon", "on"));
        // Ten seconds later somebody turns the kitchen light off at the wall.
        const followed = await mirrorChange(
            "install",
            lamp("cocina", "on"),
            lamp("cocina", "off"),
            11_000
        );
        expect(followed).toEqual(["salon"]);
        expect(lamps.get("salon")!.state).toBe("off");
    });

    it("sends nothing for a reading that did not change", async () => {
        expect(await press("salon", lamp("salon", "off"))).toEqual([]);
        expect(sent).toHaveLength(0);
    });

    it("leaves a light that cannot be reached alone", async () => {
        lamps.set("cocina", { ...lamp("cocina", "off"), online: false } as DeviceView);
        expect(await press("salon", lamp("salon", "on"))).toEqual([]);
    });
});

describe("the rules underneath", () => {
    it("sees power, then only what moved", () => {
        expect(lightChange({ state: "off", light: null }, { state: "on", light: null })).toEqual({
            power: "on"
        });
        expect(
            lightChange(
                { state: "on", light: { ...SETTINGS, brightness: { level: 50 } } },
                { state: "on", light: { ...SETTINGS, brightness: { level: 80 } } }
            )
        ).toEqual({ level: 80 });
    });

    it("treats a bulb's rounding as no change", () => {
        expect(
            lightChange(
                { state: "on", light: { ...SETTINGS, brightness: { level: 50 } } },
                { state: "on", light: { ...SETTINGS, brightness: { level: 52 } } }
            )
        ).toEqual({});
    });

    it("does not send brightness to a light that is going to be off", () => {
        expect(
            mirrorSteps({ level: 40 }, { state: "off", light: SETTINGS }).map((step) => step.action)
        ).toEqual([]);
    });

    it("forgets an echo once its window has passed", () => {
        const ledger = new EchoLedger();
        ledger.expect("x", { power: "on" }, 0);
        expect(ledger.withoutEcho("x", { power: "on" }, 1)).toEqual({});
        expect(ledger.withoutEcho("x", { power: "on" }, ECHO_WINDOW_MS + 1)).toEqual({
            power: "on"
        });
    });

    it("hears a different setting than the one that was sent", () => {
        const ledger = new EchoLedger();
        ledger.expect("x", { level: 40 }, 0);
        expect(ledger.withoutEcho("x", { level: 40 }, 1)).toEqual({});
        expect(ledger.withoutEcho("x", { level: 90 }, 1)).toEqual({ level: 90 });
    });
});
