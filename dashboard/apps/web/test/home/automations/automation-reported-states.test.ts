/**
 * A state a device reports beside its own (a full water tank) is watched on its
 * edge: once when it happens, not on every read while it stays so.
 */

import { describe, expect, it } from "vitest";
import * as auto from "@polaris-app/places/src/lib/automation-kinds";
import { reportedStates } from "@polaris-app/places/src/lib/reported-states";
import {
    createEngine,
    type AutomationRecord,
    type AutomationStore,
    type DeviceReadout,
    type Observation
} from "@polaris-app/places/src/lib/automation-engine";

function watching(to: "yes" | "no"): AutomationRecord {
    const definition = auto.definitionSchema.parse({
        timeZone: "UTC",
        triggers: [
            { id: "trig1", kind: "change", deviceId: "d", attribute: "tankFull", from: "", to }
        ],
        conditions: { match: "all", groups: [] },
        actions: [{ id: "step1", kind: "notify", message: "tank" }]
    });
    return {
        id: `a-${to}`,
        installedAppId: "i",
        placeId: "p",
        ownerId: "o",
        name: to,
        enabled: true,
        armedAt: new Date(0),
        definition
    };
}

function unit(tankFull: boolean): DeviceReadout {
    return {
        id: "d",
        kind: "dehumidifier",
        name: "Fixture dehumidifier",
        state: "on",
        door: "none",
        reading: "",
        mode: "",
        online: true,
        states: reportedStates({ air: { tankFull } })
    };
}

describe("a reported state in a device-change trigger", () => {
    it("fires once when it turns, and once when it turns back", async () => {
        const fired: string[] = [];
        let seen: Observation | null = null;
        const store = {
            enabledAutomations: async () => [watching("yes"), watching("no")],
            observation: async () => seen,
            swapObservation: async (_id: string, _previous: unknown, next: Observation) => {
                seen = next;
                return true;
            },
            createRun: async (input: { automationId: string }) => {
                fired.push(input.automationId);
                return null;
            },
            countRunsSince: async () => 0,
            wakeWaiting: async () => {},
            markAutomation: async () => {}
        } as unknown as AutomationStore;
        const engine = createEngine({
            now: () => new Date(),
            store,
            devices: { read: async () => null, act: async () => {} },
            places: async () => ({ devices: [], rooms: [] }),
            mayOperate: async () => true,
            notify: async () => {},
            log: () => {}
        });
        const read = (full: boolean) => engine.observe("i", unit(full));

        await read(false);
        expect(fired).toEqual([]);
        await read(true);
        await read(true);
        expect(fired).toEqual(["a-yes"]);
        await read(false);
        expect(fired).toEqual(["a-yes", "a-no"]);
    });

    it("is offered for a unit that says it, and refused a word it cannot be", () => {
        const device = { kind: "dehumidifier", air: { tankFull: false } } as never;
        expect(auto.attributesFor("dehumidifier", device)).toContain("tankFull");
        const bad = watching("yes").definition;
        expect(
            auto.definitionSchema.safeParse({
                ...bad,
                triggers: [{ ...bad.triggers[0], to: "maybe" }]
            }).success
        ).toBe(false);
    });
});
