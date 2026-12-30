/**
 * A two-gang switch and the automations on it (BUG-0511): each gang's change is
 * its own change, a press at the wall starts from nothing however many commands
 * came before it, and a command's echo stays part of the run's chain.
 */

import { describe, expect, it, vi } from "vitest";
import { causeContext } from "@polaris-app/places/src/lib/automation-cause";

const seen = vi.hoisted(() => ({ contexts: [] as unknown[] }));

vi.mock("@polaris-app/places/src/lib/device-accounts", () => ({
    isConnectable: () => true,
    listAccounts: async () => {
        const { causeContext } = await import("@polaris-app/places/src/lib/automation-cause");
        seen.contexts.push(causeContext.getStore());
        return [];
    }
}));
vi.mock("@polaris-app/places/src/lib/device-push", () => ({
    keepListening: () => {},
    liveAccounts: () => new Set(),
    stopListening: () => {}
}));

const watch = await import("@polaris-app/places/src/lib/device-watch");
const { createEngine } = await import("@polaris-app/places/src/lib/automation-engine");
const { tuyaSnapshots } = await import("@polaris-app/places/src/lib/drivers/tuya-vocabulary");

type Engine = typeof import("@polaris-app/places/src/lib/automation-engine");
type Store = import("@polaris-app/places/src/lib/automation-engine").AutomationStore;
type Readout = import("@polaris-app/places/src/lib/automation-engine").DeviceReadout;
type Observation = import("@polaris-app/places/src/lib/automation-engine").Observation;
type Fired = Parameters<NonNullable<Parameters<Engine["createEngine"]>[0]["central"]>>;

describe("a command's follow-up reads", () => {
    // Real timers: a faked one does not carry the async context this is about.
    it("are not part of the run that sent the command", async () => {
        causeContext.run({ depth: 3, origin: "fixture", mirror: true }, () =>
            watch.requestFollowUps("install-1", "account-1", "device-1")
        );
        await vi.waitFor(() => expect(seen.contexts).toHaveLength(1), {
            timeout: watch.FOLLOW_UP_MS[0]! + 3_000
        });
        expect(seen.contexts).toEqual([undefined]);
    }, 10_000);
});

/** A switch as Tuya lists it: `on` by gang. */
function unit(id: string, on: boolean[]): Readout[] {
    return tuyaSnapshots([
        {
            id,
            name: `Fixture ${id}`,
            category: "kg",
            online: true,
            status: on.map((value, index) => ({ code: `switch_${index + 1}`, value }))
        }
    ]).map((row) => ({
        id: row.externalId,
        kind: row.kind,
        name: row.name,
        state: row.state,
        door: "none",
        reading: "",
        mode: "",
        online: true
    }));
}

describe("one gang of a two-gang switch pressed", () => {
    it("fires only that gang's trigger, from where it was, as a fresh chain", async () => {
        const gangs = ["mirror#switch_1", "mirror#switch_2"];
        const observations = new Map<string, Observation>();
        const triggers = gangs.flatMap((deviceId) =>
            (["on", "off"] as const).map((to) => ({
                id: `${deviceId}:${to}`,
                kind: "change" as const,
                deviceId,
                attribute: "state" as const,
                from: to === "on" ? "off" : "on",
                to
            }))
        );
        const automation = {
            id: "central:fixture",
            installedAppId: "install-1",
            placeId: "place-1",
            ownerId: "owner-1",
            name: "Fixture",
            enabled: true,
            armedAt: new Date(0),
            definition: {
                timeZone: "UTC",
                triggers,
                conditions: { match: "all" as const, groups: [] },
                actions: []
            },
            central: { automationId: "fixture", legacyId: null }
        };
        const fired: { args: Fired; context: unknown }[] = [];
        const engine = createEngine({
            now: () => new Date(),
            store: {
                enabledAutomations: async () => [automation],
                observation: async (id: string) => observations.get(id) ?? null,
                swapObservation: async (id: string, _previous: unknown, next: Observation) => {
                    observations.set(id, next);
                    return true;
                },
                wakeWaiting: async () => {}
            } as unknown as Store,
            central: async (...args) => {
                fired.push({ args, context: causeContext.getStore() });
                return true;
            },
            devices: { read: async () => null, act: async () => {} },
            mayOperate: async () => true,
            notify: async () => {}
        });
        const reads = async (on: boolean[]) => {
            for (const gang of unit("mirror", on)) await engine.observe("install-1", gang);
        };

        await reads([false, false]);
        await reads([false, true]);
        await reads([false, false]);

        expect(
            fired.map(({ args: [, , cause, depth] }) => [cause.deviceId, cause.from, cause.to, depth])
        ).toEqual([
            ["mirror#switch_2", "off", "on", 0],
            ["mirror#switch_2", "on", "off", 0]
        ]);

        // A step's own command: one deeper, and the central run is handed no context.
        fired.length = 0;
        await causeContext.run({ depth: 0 }, () => reads([true, false]));
        expect(fired.map((each) => [each.args[3], each.context])).toEqual([[1, undefined]]);
        // Told again what it already is: no change, so a ring ends here.
        fired.length = 0;
        await causeContext.run({ depth: 1 }, () => reads([true, false]));
        expect(fired).toEqual([]);
    });
});
