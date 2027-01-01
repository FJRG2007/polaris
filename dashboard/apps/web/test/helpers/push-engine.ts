/**
 * A listened-to account whose every pushed change is read into a real
 * automation engine: what a driver's `listen` has to carry for a trigger to
 * start, with no timer anywhere.
 */

import { createEngine } from "@polaris-app/places/src/lib/automation-engine";
import type { Credentials, DeviceDriver } from "@polaris-app/places/src/lib/drivers/contract";

type Store = import("@polaris-app/places/src/lib/automation-engine").AutomationStore;
type Observation = import("@polaris-app/places/src/lib/automation-engine").Observation;

/** What a trigger watches: one device's state, or the word it reads. */
export interface Watched {
    readonly deviceId: string;
    readonly attribute?: "state" | "reading";
}

export async function listenIntoEngine(driver: DeviceDriver, credentials: Credentials, watched: Watched) {
    const observations = new Map<string, Observation>();
    const fired: unknown[][] = [];
    const engine = createEngine({
        now: () => new Date(),
        store: {
            enabledAutomations: async () => [
                {
                    id: "central:fixture",
                    installedAppId: "install-1",
                    placeId: "place-1",
                    ownerId: "owner-1",
                    name: "Fixture",
                    enabled: true,
                    armedAt: new Date(0),
                    definition: {
                        timeZone: "UTC",
                        triggers: [
                            {
                                id: "watched",
                                kind: "change",
                                deviceId: watched.deviceId,
                                attribute: watched.attribute ?? "state",
                                from: "",
                                to: ""
                            }
                        ],
                        conditions: { match: "all", groups: [] },
                        actions: []
                    },
                    central: { automationId: "fixture", legacyId: null }
                }
            ],
            observation: async (id: string) => observations.get(id) ?? null,
            swapObservation: async (id: string, _previous: unknown, next: Observation) => {
                observations.set(id, next);
                return true;
            },
            wakeWaiting: async () => {}
        } as unknown as Store,
        central: async (_automation, _key, cause) => {
            fired.push([cause.from, cause.to]);
            return true;
        },
        devices: { read: async () => null, act: async () => {} },
        mayOperate: async () => true,
        notify: async () => {}
    });
    let reads = 0;
    let reading = Promise.resolve();
    const read = async () => {
        for (const row of await driver.list(credentials))
            await engine.observe("install-1", {
                id: row.externalId,
                kind: row.kind,
                name: row.name,
                state: row.state,
                door: "none",
                reading: row.value == null ? "" : String(row.value),
                mode: "",
                online: row.online
            });
        reads += 1;
    };
    const changed = () => {
        reading = reading.then(read).catch((error) => console.error(error));
    };
    const covered: boolean[] = [];
    const stop = new AbortController();
    // The read an account gets when it is first connected.
    changed();
    await reading;
    const done = driver.listen!(credentials, changed, stop.signal, (live) => covered.push(live));
    return { fired, covered, stop, done, reads: () => reads };
}
