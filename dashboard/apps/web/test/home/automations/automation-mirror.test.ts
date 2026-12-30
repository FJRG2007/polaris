/**
 * "Keep these the same" and the guards against automations that set each other
 * off: a mirror copies a device's on or off to the others and never echoes it
 * back; a runaway pair of ordinary rules is stopped by depth and by rate and
 * says so; and a ring is found from what the rules say, before anything runs.
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it } from "vitest";
import * as auto from "@polaris-app/places/src/lib/automation-kinds";
import * as nodes from "@polaris-app/places/src/lib/automation-nodes";
import * as loops from "@polaris-app/places/src/lib/automation-loops";
import type { DeviceAction } from "@polaris-app/places/src/lib/device-kinds";
import {
    BURST_MAX,
    BURST_WINDOW_MS,
    MAX_DEPTH,
    StepRefusal,
    createEngine,
    type AutomationEngine,
    type AutomationRecord,
    type AutomationStore,
    type CentralBurst,
    type DeviceReadout,
    type Observation,
    type RunRecord
} from "@polaris-app/places/src/lib/automation-engine";

const INSTALL = "install-1";
const SECOND = 1000;

/** The rows, in memory, with the promises the database store makes. */
class MemoryStore implements AutomationStore {
    readonly automations = new Map<string, AutomationRecord>();
    readonly runs = new Map<string, RunRecord>();
    readonly observations = new Map<string, Observation>();
    private sequence = 0;

    async enabledAutomations(installedAppId: string) {
        return [...this.automations.values()].filter(
            (each) => each.enabled && each.installedAppId === installedAppId
        );
    }
    async automation(id: string) {
        return this.automations.get(id) ?? null;
    }
    async createRun(input: Parameters<AutomationStore["createRun"]>[0]) {
        const taken = [...this.runs.values()].some(
            (run) => run.automationId === input.automationId && run.firingKey === input.firingKey
        );
        if (taken) return null;
        this.sequence += 1;
        const run: RunRecord = {
            id: `run-${this.sequence}`,
            automationId: input.automationId,
            firingKey: input.firingKey,
            cause: input.cause,
            depth: input.depth,
            status: input.status,
            step: 0,
            dueAt: input.dueAt,
            waitUntil: null,
            waitDeviceId: null,
            lockedUntil: null,
            steps: input.steps ?? [],
            reason: input.reason ?? null,
            startedAt: input.startedAt,
            finishedAt: input.finishedAt ?? null
        };
        this.runs.set(run.id, run);
        return run;
    }
    async countRunsSince(automationId: string, since: Date) {
        return [...this.runs.values()].filter(
            (run) =>
                run.automationId === automationId &&
                run.startedAt.getTime() >= since.getTime() &&
                run.status !== "skipped" &&
                run.status !== "limited"
        ).length;
    }
    async claimDueRuns(now: Date, lockUntil: Date, limit: number) {
        const free = (run: RunRecord) =>
            !run.lockedUntil || run.lockedUntil.getTime() < now.getTime();
        const due = [...this.runs.values()]
            .filter(
                (run) =>
                    ((run.status === "queued" || run.status === "waiting") &&
                        run.dueAt !== null &&
                        run.dueAt.getTime() <= now.getTime() &&
                        free(run)) ||
                    (run.status === "running" && run.lockedUntil !== null && free(run))
            )
            .slice(0, limit);
        for (const run of due) this.runs.set(run.id, { ...run, lockedUntil: lockUntil });
        return due;
    }
    async saveRun(id: string, patch: Partial<RunRecord>) {
        const run = this.runs.get(id);
        if (!run || auto.runFinished(run.status)) return false;
        this.runs.set(id, { ...run, ...patch });
        return true;
    }
    async wakeWaiting() {}
    async markAutomation() {}
    async observation(deviceId: string) {
        return this.observations.get(deviceId) ?? null;
    }
    async swapObservation(deviceId: string, previous: Observation | null, next: Observation) {
        const current = this.observations.get(deviceId) ?? null;
        if (JSON.stringify(current) !== JSON.stringify(previous)) return false;
        this.observations.set(deviceId, next);
        return true;
    }
    async pruneRuns() {}
    runsOf(automationId: string): RunRecord[] {
        return [...this.runs.values()].filter((run) => run.automationId === automationId);
    }
}

let now: Date;
let store: MemoryStore;
let devices: Map<string, DeviceReadout>;
let acted: { deviceId: string; action: DeviceAction }[];
let engine: AutomationEngine;
let central: { firingKey: string; cause: auto.RunCause; depth: number; burst?: CentralBurst }[];

function boot(): AutomationEngine {
    const made = createEngine({
        central: async (_automation, firingKey, cause, depth, burst) => {
            central.push({ firingKey, cause, depth, ...(burst ? { burst } : {}) });
            return true;
        },
        now: () => now,
        store,
        devices: {
            async read(_install, deviceId) {
                return devices.get(deviceId) ?? null;
            },
            async act(_install, deviceId, action) {
                acted.push({ deviceId, action });
                const device = devices.get(deviceId);
                if (!device) throw new StepRefusal("That device is not here");
                const state =
                    action === "turn-on" ? "on" : action === "turn-off" ? "off" : "locked";
                devices.set(deviceId, { ...device, state });
                // What the device service does after every press: tells the automations.
                await made.observe(INSTALL, devices.get(deviceId)!);
            }
        },
        places: async () => ({ devices: [], rooms: [] }),
        mayOperate: async () => true,
        notify: async () => {},
        log: () => {}
    });
    return made;
}

function light(id: string, state: string): DeviceReadout {
    return {
        id,
        kind: "light",
        name: `Fixture ${id}`,
        state,
        door: "none",
        reading: "",
        mode: "",
        online: true
    };
}

function save(id: string, definition: auto.AutomationDefinition): void {
    store.automations.set(id, {
        id,
        installedAppId: INSTALL,
        placeId: "place-1",
        ownerId: "owner-1",
        name: `Fixture ${id}`,
        enabled: true,
        armedAt: new Date(now.getTime() - 3_600_000),
        definition
    });
}

/** Tell the engine what a device reads now, as a sync would, outside any run. */
async function reads(device: DeviceReadout): Promise<void> {
    devices.set(device.id, device);
    await engine.observe(INSTALL, device);
}

function onChange(deviceId: string, id: string): auto.Trigger {
    return { id, kind: "change", deviceId, attribute: "state", from: "", to: "" };
}

function toggles(id: string, deviceId: string): auto.Step {
    return { id, kind: "device", deviceId, do: "toggle" };
}

function rule(id: string, when: auto.Trigger, ...then: auto.Step[]): loops.LoopRule {
    return { id, name: `Rule ${id}`, definition: { triggers: [when], actions: then } };
}

const definitionOf = (...ids: string[]) => auto.mirrorDefinition(ids, "UTC");

beforeEach(() => {
    now = new Date("2026-09-30T06:00:00.000Z");
    store = new MemoryStore();
    devices = new Map();
    acted = [];
    central = [];
    engine = boot();
});

describe("a mirror", () => {
    beforeEach(async () => {
        save("mirror", definitionOf("a", "b"));
        await reads(light("a", "off"));
        await reads(light("b", "off"));
        now = new Date(now.getTime() + 5 * SECOND);
    });

    it("applies a change on the first to the second", async () => {
        await reads(light("a", "on"));
        await engine.drain();
        expect(acted).toEqual([{ deviceId: "b", action: "turn-on" }]);
        expect(devices.get("b")?.state).toBe("on");
    });

    it("applies a change on the second to the first, off as well as on", async () => {
        await reads(light("a", "on"));
        await engine.drain();
        acted.length = 0;
        now = new Date(now.getTime() + 5 * SECOND);
        await reads(light("b", "off"));
        await engine.drain();
        expect(acted).toEqual([{ deviceId: "a", action: "turn-off" }]);
        expect(devices.get("a")?.state).toBe("off");
    });

    it("does not echo: its own change is not answered, so one change is one run", async () => {
        await reads(light("a", "on"));
        await engine.drain();
        await engine.drain();
        expect(acted).toEqual([{ deviceId: "b", action: "turn-on" }]);
        const runs = store.runsOf("mirror");
        expect(runs).toHaveLength(1);
        expect(runs[0]?.status).toBe("succeeded");
        expect(runs.some((run) => run.reason === "loop")).toBe(false);
    });

    it("is not held back for being used: every change is one run, however often", async () => {
        for (let round = 0; round < 8; round += 1) {
            now = new Date(now.getTime() + 2 * SECOND);
            await reads(light("a", round % 2 === 0 ? "on" : "off"));
            await engine.drain();
        }
        const runs = store.runsOf("mirror");
        expect(runs).toHaveLength(8);
        expect(runs.every((run) => run.status === "succeeded")).toBe(true);
        expect(devices.get("b")?.state).toBe("off");
    });

    it("still does nothing when the echo arrives from a later sync, outside any run", async () => {
        await reads(light("a", "on"));
        await engine.drain();
        acted.length = 0;
        // b was told on; a sync now reports it as a change nobody's step is behind.
        devices.set("b", light("b", "off"));
        store.observations.delete("b");
        await reads(light("b", "off"));
        now = new Date(now.getTime() + 5 * SECOND);
        await reads(light("b", "on"));
        await engine.drain();
        // a is already on: nothing to copy, so nothing is sent back.
        expect(acted).toEqual([]);
    });

    it("leaves a device that is already there alone", async () => {
        await reads(light("b", "on"));
        await engine.drain();
        acted.length = 0;
        now = new Date(now.getTime() + 5 * SECOND);
        // b is on already; a joins it.
        devices.set("a", light("a", "off"));
        await reads(light("a", "on"));
        await engine.drain();
        expect(acted).toEqual([]);
    });

    it("tells every other device of a larger set, and none twice", async () => {
        save("three", definitionOf("x", "y", "z"));
        for (const id of ["x", "y", "z"]) await reads(light(id, "off"));
        now = new Date(now.getTime() + 5 * SECOND);
        acted.length = 0;
        await reads(light("y", "on"));
        await engine.drain();
        expect(acted.map((entry) => entry.deviceId).sort()).toEqual(["x", "z"]);
        expect(devices.get("x")?.state).toBe("on");
        expect(devices.get("z")?.state).toBe("on");
    });

    it("copies the source as it is now, so a late echo cannot undo a newer change", async () => {
        await reads(light("a", "on"));
        // a goes off again before the run looks at it: the run follows a, not the stale event.
        devices.set("a", light("a", "off"));
        await engine.drain();
        expect(devices.get("b")?.state).not.toBe("on");
    });

    it("asks for two devices, and no more than it can keep", () => {
        expect(auto.definitionSchema.safeParse(definitionOf("a", "b")).success).toBe(true);
        expect(auto.definitionSchema.safeParse(definitionOf("a")).success).toBe(false);
        const many = auto.mirrorDefinition(["a", "b", "c", "d", "e", "f", "g", "h"], "UTC");
        expect(
            auto.deviceTargets(many.actions[0] as auto.Step & { deviceId: string })
        ).toHaveLength(auto.MIRROR_MAX);
    });
});

describe("a runaway pair of ordinary rules", () => {
    it("is stopped by the chain depth and says it is a loop", async () => {
        save("one", {
            timeZone: "UTC",
            triggers: [onChange("a", "t1")],
            conditions: { match: "all", groups: [] },
            actions: [toggles("s1", "b")]
        });
        save("two", {
            timeZone: "UTC",
            triggers: [onChange("b", "t2")],
            conditions: { match: "all", groups: [] },
            actions: [toggles("s2", "a")]
        });
        await reads(light("a", "off"));
        await reads(light("b", "off"));
        now = new Date(now.getTime() + 5 * SECOND);
        await reads(light("a", "on"));
        await engine.drain();
        await engine.drain();
        expect(acted.length).toBeLessThanOrEqual(MAX_DEPTH + 1);
        const stopped = [...store.runs.values()].filter(
            (run) => run.status === "refused" && run.reason === "loop"
        );
        expect(stopped.length).toBeGreaterThan(0);
    });

    it("is stopped by the burst guard when the changes reach the engine with no run behind them", async () => {
        save("flip", {
            timeZone: "UTC",
            triggers: [onChange("plug", "t1")],
            conditions: { match: "all", groups: [] },
            actions: [{ id: "n", kind: "notify", message: "again" }]
        });
        await reads(light("plug", "off"));
        for (let round = 0; round < BURST_MAX + 5; round += 1) {
            now = new Date(now.getTime() + SECOND);
            await reads(light("plug", round % 2 === 0 ? "on" : "off"));
        }
        const runs = store.runsOf("flip");
        expect(runs.filter((run) => run.status === "queued")).toHaveLength(BURST_MAX);
        const loop = runs.filter((run) => run.status === "refused" && run.reason === "loop");
        // Said once for the minute, not once per change.
        expect(loop).toHaveLength(1);
    });

    it("leaves presses of Run now alone", async () => {
        save("press", {
            timeZone: "UTC",
            triggers: [{ id: "m", kind: "manual" }],
            conditions: { match: "all", groups: [] },
            actions: [{ id: "n", kind: "notify", message: "hi" }]
        });
        for (let press = 0; press < BURST_MAX + 3; press += 1)
            await engine.runNow(store.automations.get("press")!, "Fixture person", `p-${press}`);
        expect(store.runsOf("press").filter((run) => run.status === "queued")).toHaveLength(
            BURST_MAX + 3
        );
    });
});

describe("a central automation", () => {
    const CENTRAL = "6f0f9a56-3b0d-4a39-9e5e-5d8a1b1f2c12";

    /** As `centralRecords` hands it over: its triggers only, the run is central's. */
    function saveCentral(definition: auto.AutomationDefinition): AutomationRecord {
        const record: AutomationRecord = {
            id: `central:${CENTRAL}`,
            installedAppId: INSTALL,
            placeId: "place-1",
            ownerId: "owner-1",
            name: "Fixture central",
            enabled: true,
            armedAt: new Date(now.getTime() - 3_600_000),
            definition: { ...definition, actions: [] },
            central: { automationId: CENTRAL, legacyId: null }
        };
        store.automations.set(record.id, record);
        return record;
    }

    it("hands a device-caused firing over with the loop guard, and writes no run here", async () => {
        saveCentral({
            timeZone: "UTC",
            triggers: [onChange("a", "t1")],
            conditions: { match: "all", groups: [] },
            actions: []
        });
        await reads(light("a", "off"));
        now = new Date(now.getTime() + 5 * SECOND);
        await reads(light("a", "on"));
        expect(central).toHaveLength(1);
        expect(central[0]?.burst).toEqual({ max: BURST_MAX, windowMs: BURST_WINDOW_MS });
        expect(store.runs.size).toBe(0);
    });

    it("hands Run now over without the loop guard", async () => {
        const record = saveCentral({
            timeZone: "UTC",
            triggers: [{ id: "m", kind: "manual" }],
            conditions: { match: "all", groups: [] },
            actions: []
        });
        await engine.runNow(record, "Fixture person", "p-1");
        expect(central).toHaveLength(1);
        expect(central[0]?.burst).toBeUndefined();
    });

    it("as a mirror, does not answer the change its own device step made", async () => {
        const definition = definitionOf("a", "b");
        const record = saveCentral(definition);
        await reads(light("a", "off"));
        await reads(light("b", "off"));
        now = new Date(now.getTime() + 5 * SECOND);
        await reads(light("a", "on"));
        expect(central).toHaveLength(1);
        // The central run's device node, as `automation-central.ts` calls it.
        const step = definition.actions[0] as Extract<auto.Step, { kind: "device" }>;
        const outcome = await engine.actFor(record, central[0]!.depth, step, central[0]!.cause);
        expect(outcome.outcome).toBe("ok");
        expect(acted).toEqual([{ deviceId: "b", action: "turn-on" }]);
        expect(central).toHaveLength(1);
    });
});

describe("a ring found when the automation is saved", () => {
    it("names the rules that toggle each other", () => {
        const one = rule("one", onChange("a", "t1"), toggles("s1", "b"));
        const two = rule("two", onChange("b", "t2"), toggles("s2", "a"));
        const ring = loops.ringWith(one, [two]);
        expect(ring?.names).toEqual(["Rule one", "Rule two"]);
    });

    it("finds a ring of four that sends each device both ways", () => {
        const change = (device: string, to: string, id: string): auto.Trigger => ({
            ...onChange(device, id),
            to
        });
        const turn = (device: string, action: "turn-on" | "turn-off"): auto.Step => ({
            id: `s-${device}-${action}`,
            kind: "device",
            deviceId: device,
            do: action
        });
        const all = [
            rule("w", change("a", "on", "t1"), turn("b", "turn-on")),
            rule("x", change("b", "on", "t2"), turn("a", "turn-off")),
            rule("y", change("a", "off", "t3"), turn("b", "turn-off")),
            rule("z", change("b", "off", "t4"), turn("a", "turn-on"))
        ];
        expect(loops.rings(all)).toHaveLength(1);
        expect(loops.rings(all)[0]?.ids).toEqual(["w", "x", "y", "z"]);
    });

    it("finds a rule that toggles the device it listens to", () => {
        expect(loops.rings([rule("self", onChange("a", "t"), toggles("s", "a"))])).toHaveLength(1);
    });

    it("finds automations that start each other", () => {
        const call = (id: string, to: string): loops.LoopRule =>
            rule(id, { id: "m", kind: "manual" }, { id: "r", kind: "run", automationId: to });
        expect(loops.rings([call("p", "q"), call("q", "p")])).toHaveLength(1);
    });

    it("says nothing about rules that settle: asking for what is already so changes nothing", () => {
        const turnOn = (id: string, device: string): auto.Step => ({
            id,
            kind: "device",
            deviceId: device,
            do: "turn-on"
        });
        const pair = [
            rule("one", onChange("a", "t1"), turnOn("s1", "b")),
            rule("two", onChange("b", "t2"), turnOn("s2", "a"))
        ];
        expect(loops.rings(pair)).toEqual([]);
        expect(loops.rings([rule("calm", onChange("a", "t"), turnOn("s", "a"))])).toEqual([]);
    });

    it("leaves a mirror out, however its devices are used elsewhere", () => {
        const mirror: loops.LoopRule = {
            id: "mirror",
            name: "Mirror",
            definition: definitionOf("a", "b")
        };
        const other = rule("other", onChange("a", "t"), toggles("s", "b"));
        expect(loops.rings([mirror])).toEqual([]);
        expect(loops.ringWith(other, [mirror])).toBeNull();
    });

    it("reads a central graph as a rule", () => {
        const placeId = "6f0f9a56-3b0d-4a39-9e5e-5d8a1b1f2c11";
        const graphOf = (listen: string, flip: string) => {
            const graph = core.emptyGraph("UTC");
            graph.nodes = [
                {
                    id: "trig1",
                    type: nodes.triggerNodeType("change"),
                    typeVersion: 1,
                    config: {
                        kind: "change",
                        deviceId: listen,
                        attribute: "state",
                        from: "",
                        to: "",
                        placeId
                    }
                },
                {
                    id: "step1",
                    type: nodes.stepNodeType("device"),
                    typeVersion: 1,
                    config: { kind: "device", deviceId: flip, do: "toggle", placeId }
                }
            ];
            graph.edges = [{ from: { node: "trig1", port: "next" }, to: { node: "step1" } }];
            return graph;
        };
        const one = loops.ruleOfGraph("one", "One", graphOf("a", "b"));
        const two = loops.ruleOfGraph("two", "Two", graphOf("b", "a"));
        expect(one?.definition.actions).toHaveLength(1);
        expect(loops.ringWith(one!, [two!])?.names).toEqual(["One", "Two"]);
        expect(loops.ruleOfGraph("bad", "Bad", "not a graph")).toBeNull();
    });
});

describe("triggers written by an assistant, on a central automation", () => {
    const trio = ["a", "b", "c"];

    /** As the central engine hands them over: each trigger read off its node. */
    function central_(id: string, configs: Record<string, unknown>): void {
        const triggers = Object.entries(configs).map(([nodeId, config]) => {
            const trigger = nodes.triggerOfNode(nodeId, config);
            expect(trigger, nodeId).not.toBeNull();
            return trigger!;
        });
        save(id, { ...definitionOf("a", "b"), triggers, actions: [] });
        store.automations.set(id, {
            ...store.automations.get(id)!,
            central: { automationId: id, legacyId: null }
        });
    }

    beforeEach(async () => {
        for (const id of trio) await reads(light(id, "off"));
    });

    it("fires on the stored on/off words whatever the node is called", async () => {
        const base = { placeId: "place-1", kind: "change", attribute: "state" };
        // Ids the core graph allows: short, dashed, underscored, capitalised.
        central_("old", {
            t1: { ...base, deviceId: "a", from: "off", to: "on" },
            "a-off": { ...base, deviceId: "a", from: "on", to: "off" },
            Trigger_B_on: { ...base, deviceId: "b", from: "off", to: "on" }
        });
        await reads(light("a", "on"));
        await reads(light("a", "off"));
        await reads(light("b", "on"));
        expect(central.map((each) => each.cause.kind === "change" && each.cause.triggerId)).toEqual([
            "t1",
            "a-off",
            "Trigger_B_on"
        ]);
    });

    it("takes one trigger over several devices with no from or to", async () => {
        central_("all", {
            "on-any": {
                placeId: "place-1",
                kind: "change",
                attribute: "state",
                deviceId: "a",
                targets: [
                    { kind: "device", id: "b" },
                    { kind: "device", id: "c" }
                ]
            }
        });
        await reads(light("c", "on"));
        await reads(light("b", "on"));
        expect(central.map((each) => each.cause.kind === "change" && each.cause.deviceId)).toEqual([
            "c",
            "b"
        ]);
    });

    it("keeps three lights together with one mirror step and no ping-pong", async () => {
        save("sync", definitionOf(...trio));
        for (const [source, state] of [
            ["a", "on"],
            ["c", "off"],
            ["b", "on"]
        ] as const) {
            acted.length = 0;
            now = new Date(now.getTime() + 5 * SECOND);
            await reads(light(source, state));
            await engine.drain();
            expect(acted.map((each) => each.deviceId).sort()).toEqual(
                trio.filter((id) => id !== source)
            );
            expect(trio.map((id) => devices.get(id)!.state)).toEqual([state, state, state]);
        }
        expect(store.runsOf("sync")).toHaveLength(3);
    });

    it("refuses a word it would never read, when the node is saved", () => {
        const config = {
            placeId: "11111111-1111-4111-8111-111111111111",
            kind: "change",
            deviceId: "a",
            attribute: "state",
            from: "false",
            to: "true"
        };
        const checked = nodes.checkedTriggerNodeConfig("change").safeParse(config);
        expect(checked.error?.issues.map((issue) => issue.path.join("."))).toEqual(["from", "to"]);
        expect(
            nodes.checkedTriggerNodeConfig("change").safeParse({ ...config, from: "", to: "on" })
                .success
        ).toBe(true);
    });
});
