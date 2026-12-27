import { describe, expect, it, vi } from "vitest";
import {
    createScenes,
    pickScene,
    type Activation,
    type ScenePorts
} from "../../../../places/src/lib/scenes";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("../../../../places/src/lib/devices", () => ({ listDevices: vi.fn() }));
vi.mock("../../../../places/src/lib/automation-scope", () => ({ targetScope: vi.fn() }));
vi.mock("../../../../places/src/lib/automation-central", () => ({ LEGACY_PREFIX: "place:" }));

const PLACE = "place-1";
const ACTOR = { id: "user-1", name: "Sam" };

function device(id: string, extra: Record<string, unknown> = {}) {
    return {
        id,
        name: id,
        kind: "light",
        state: "off",
        online: true,
        controllable: true,
        gone: null,
        light: null,
        climate: null,
        air: null,
        ...extra
    } as never;
}

function graphOf(...deviceIds: string[]) {
    return {
        nodes: deviceIds.map((deviceId, at) => ({
            id: `n${at}`,
            type: "home.action.device",
            config: { placeId: PLACE, deviceId, do: "turn-on" }
        }))
    } as never;
}

function setup(devices: Record<string, unknown>[] = []) {
    let rows: Activation[] = [];
    let now = devices as never[];
    const acts: string[] = [];
    const sources = [
        { id: "movie", name: "Movie mode", icon: "film", color: "primary", graph: graphOf("lamp", "strip") },
        { id: "night", name: "Night", icon: "moon", color: "primary", graph: graphOf("strip") }
    ];
    const ports: ScenePorts = {
        automations: async () => sources,
        candidates: async () =>
            sources.map((source) => ({
                ...source,
                marked: false,
                published: false,
                enabled: false,
                canEdit: true
            })),
        change: vi.fn(async () => null),
        legacyGraphs: async () => [],
        run: vi.fn(async () => undefined),
        stop: vi.fn(async () => undefined),
        scope: async () => ({}) as never,
        cameraIds: async () => [],
        devices: async () => now,
        cameras: async () => [],
        act: vi.fn(async (_install: string, id: string, step: { action: string }) => {
            acts.push(`${id}:${step.action}`);
        }),
        privacy: async () => true,
        store: {
            list: async () => rows,
            save: async (_install, _by, row) => {
                rows = rows.filter(
                    (old) =>
                        old.automationId !== row.automationId &&
                        !old.deviceIds.some((id) => row.deviceIds.includes(id))
                );
                rows.push(row);
            },
            remove: async (_install, id) => {
                rows = rows.filter((row) => row.automationId !== id);
            }
        }
    };
    return {
        ports,
        acts,
        scenes: createScenes(ports),
        rows: () => rows,
        setDevices: (next: unknown[]) => {
            now = next as never[];
        }
    };
}

describe("turning a scene on", () => {
    it("keeps how its devices were before running it, and only once", async () => {
        const world = setup([device("lamp", { state: "on" }), device("strip"), device("other")]);
        await world.scenes.activate("install", ACTOR, "movie");
        world.setDevices([device("lamp"), device("strip", { state: "on" })]);
        await world.scenes.activate("install", ACTOR, "movie");

        expect(world.ports.run).toHaveBeenCalledTimes(1);
        const snapshot = world.rows()[0]!.snapshot as { devices: { id: string; state: string }[] };
        expect(snapshot.devices.map((row) => [row.id, row.state])).toEqual([
            ["lamp", "on"],
            ["strip", "off"]
        ]);
    });

    it("leaves nothing on when the run is refused", async () => {
        const world = setup([device("lamp")]);
        vi.mocked(world.ports.run).mockRejectedValueOnce(new Error("no"));
        await expect(world.scenes.activate("install", ACTOR, "movie")).rejects.toThrow("no");
        expect(world.rows()).toEqual([]);
    });

    it("stops showing an earlier scene that touches the same devices", async () => {
        const world = setup([device("lamp"), device("strip")]);
        await world.scenes.activate("install", ACTOR, "movie");
        await world.scenes.activate("install", ACTOR, "night");
        const list = await world.scenes.list("install", ACTOR.id, PLACE);
        expect(list.map((row) => [row.id, row.active])).toEqual([
            ["movie", false],
            ["night", true]
        ]);
    });

    it("refuses a scene this person may not run", async () => {
        const world = setup();
        await expect(world.scenes.activate("install", ACTOR, "other")).rejects.toThrow();
        expect(world.ports.run).not.toHaveBeenCalled();
    });
});

describe("turning a scene off", () => {
    it("ends its runs and puts devices back, dimming after switching on", async () => {
        const dim = { brightness: { level: 30 }, temperature: null, color: null };
        const bright = { brightness: { level: 90 }, temperature: null, color: null };
        const world = setup([device("lamp", { state: "on", light: dim }), device("strip")]);
        await world.scenes.activate("install", ACTOR, "movie");
        world.setDevices([device("lamp", { light: bright }), device("strip", { state: "on" })]);

        await expect(world.scenes.deactivate("install", ACTOR, "movie")).resolves.toEqual([]);
        expect(world.ports.stop).toHaveBeenCalledWith(ACTOR.id, "movie");
        expect(world.acts.filter((act) => act.startsWith("lamp"))).toEqual([
            "lamp:turn-on",
            "lamp:set-brightness"
        ]);
        expect(world.acts).toContain("strip:turn-off");
        expect(world.rows()).toEqual([]);
    });

    it("restores the rest when one device is offline or refuses", async () => {
        const world = setup([device("lamp"), device("strip")]);
        await world.scenes.activate("install", ACTOR, "movie");
        world.setDevices([device("lamp", { online: false }), device("strip")]);
        await expect(world.scenes.deactivate("install", ACTOR, "movie")).resolves.toEqual([
            { name: "lamp", reason: "offline" }
        ]);
        expect(world.acts).toEqual(["strip:turn-off"]);
        expect(world.rows()).toEqual([]);
    });

    it("never unlocks a door on its way out", async () => {
        const lock = (state: string) => device("lamp", { kind: "lock", state });
        const world = setup([lock("unlocked")]);
        await world.scenes.activate("install", ACTOR, "movie");
        world.setDevices([lock("locked")]);
        await expect(world.scenes.deactivate("install", ACTOR, "movie")).resolves.toEqual([
            { name: "lamp", reason: "leftLocked" }
        ]);
        expect(world.acts).toEqual([]);
    });
});

describe("naming a scene", () => {
    const list = [{ id: "a", name: "Movie mode", icon: "film" as const, color: "primary" as const, active: false }];

    it("finds it by name whatever the casing, and says when it cannot", () => {
        expect(pickScene(list, " movie MODE ")).toBe(list[0]);
        expect(typeof pickScene(list, "party")).toBe("string");
    });
});

describe("cinema mode", () => {
    const backlit = (indicator: string) => ({
        powerOn: null,
        indicator,
        indicators: ["off", "on"],
        childLock: null,
        countdown: null
    });
    const at = (roomId: string, id: string, extra: Record<string, unknown> = {}) =>
        device(id, { roomId, labelIds: [], ...extra }) as unknown as Record<string, unknown>;
    const house = (state: string, indicator: string) => [
        at("living", "living-light", { state }),
        at("kitchen", "kitchen-light", { state }),
        at("bathroom", "bathroom-light", { state: "on" }),
        ...["living", "kitchen", "bedroom"].map((room) =>
            at(room, `${room}-switch`, {
                kind: "switch",
                state: "on",
                switchSettings: backlit(indicator)
            })
        ),
        at("living", "plain-switch", { kind: "switch", state: "on", switchSettings: null })
    ];
    const step = (nodeId: string, config: Record<string, unknown>) => ({
        id: nodeId,
        type: "home.action.device",
        config: { placeId: PLACE, deviceId: "", ...config }
    });
    const graph = {
        nodes: [
            step("lights", {
                do: "turn-off",
                targets: [{ kind: "place", id: "all" }],
                only: ["light"],
                exclude: [{ kind: "room", id: "bathroom" }]
            }),
            step("backlights", {
                do: "backlight-off",
                targets: [
                    { kind: "room", id: "living" },
                    { kind: "room", id: "kitchen" }
                ],
                only: ["switch"]
            })
        ]
    } as never;

    it("leaves the bathroom alone, and brings lights and backlights back", async () => {
        const world = setup(house("on", "on"));
        world.ports.automations = async () => [
            { id: "cinema", name: "Cinema mode", icon: "film", color: "primary", graph }
        ];
        world.ports.scope = async () => ({
            devices: house("on", "on") as never,
            rooms: []
        });
        const commands: unknown[] = [];
        world.ports.act = async (_install, id, sent) => {
            commands.push([id, sent.action, (sent.command as { value?: string })?.value]);
        };
        const scenes = createScenes(world.ports);

        await scenes.activate("install", ACTOR, "cinema");
        expect([...world.rows()[0]!.deviceIds].sort()).toEqual([
            "kitchen-light",
            "kitchen-switch",
            "living-light",
            "living-switch"
        ]);
        world.setDevices(house("off", "off"));
        await expect(scenes.deactivate("install", ACTOR, "cinema")).resolves.toEqual([]);

        expect(commands).toEqual(
            expect.arrayContaining([
                ["living-light", "turn-on", undefined],
                ["kitchen-light", "turn-on", undefined],
                ["living-switch", "set-option", "on"],
                ["kitchen-switch", "set-option", "on"]
            ])
        );
        expect(commands.filter(([id]: never) => String(id).startsWith("bathroom"))).toEqual([]);
    });
});

describe("scene candidates", () => {
    it("offers only what has a step at this place, without the graph", async () => {
        const { ports } = setup();
        const scenes = createScenes(ports);
        const here = await scenes.candidates("user-1", PLACE);
        expect(here.map((row) => row.id)).toEqual(["movie", "night"]);
        expect(here[0]).not.toHaveProperty("graph");
        expect(await scenes.candidates("user-1", "elsewhere")).toEqual([]);
    });
});
