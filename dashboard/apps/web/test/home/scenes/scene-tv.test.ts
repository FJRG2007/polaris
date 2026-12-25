import { describe, expect, it, vi } from "vitest";
import { parseMediaPlayer } from "@/lib/cast/roku";
import { DEFAULT_PLAYBACK_APPS, isPlaying } from "../../../../places/src/lib/tv-playback";
import { followTvs, type SceneTvPorts, type SceneTvRow } from "../../../../places/src/lib/scene-tv";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("../../../../places/src/lib/devices", () => ({ listDevices: vi.fn() }));
vi.mock("../../../../places/src/lib/scenes", () => ({ scenes: {} }));
vi.mock("../../../../places/src/lib/device-watch", () => ({ readAccounts: vi.fn() }));
vi.mock("../../../../places/src/lib/automation-runtime", () => ({ mayOperate: vi.fn() }));

function tv(app: string, playback = "", extra: Record<string, unknown> = {}) {
    const properties = [
        { id: "playing", value: app },
        ...(playback ? [{ id: "playback", value: playback }] : [])
    ];
    return {
        id: "tv",
        kind: "tv",
        state: "on",
        online: true,
        gone: null,
        profile: { properties },
        ...extra
    } as never;
}

describe("whether a TV is playing", () => {
    const apps = DEFAULT_PLAYBACK_APPS;

    it("follows play and pause where the TV says them", () => {
        expect(isPlaying(tv("Netflix", "playing"), apps)).toBe(true);
        expect(isPlaying(tv("Netflix", "paused"), apps)).toBe(false);
        expect(isPlaying(tv("Netflix", "stopped"), apps)).toBe(false);
    });

    it("takes the open app where the TV says no more", () => {
        expect(isPlaying(tv("disney-plus"), apps)).toBe(true);
        expect(isPlaying(tv("YouTube"), apps)).toBe(false);
        expect(isPlaying(tv("YouTube"), ["YouTube"])).toBe(true);
        expect(isPlaying(tv(""), apps)).toBe(false);
    });

    it("stops when the TV is off and says nothing when it cannot be read", () => {
        expect(isPlaying(tv("Netflix", "", { state: "off" }), apps)).toBe(false);
        expect(isPlaying(tv("Netflix", "", { online: false }), apps)).toBeNull();
    });

    it("reads a Roku's media player", () => {
        expect(parseMediaPlayer('<player state="pause" error="false"/>')).toBe("paused");
        expect(parseMediaPlayer("<nothing/>")).toBeNull();
    });
});

describe("a scene that follows a TV", () => {
    function setup() {
        let row: SceneTvRow = {
            automationId: "cinema",
            deviceId: "tv",
            apps: ["Netflix"],
            userId: "user",
            playing: null,
            started: false
        };
        let now = tv("Netflix", "playing");
        let on = false;
        const calls: string[] = [];
        const ports: SceneTvPorts = {
            rows: async () => [row],
            devices: async () => [now],
            claim: async (_row, playing) => {
                row = { ...row, playing };
                return true;
            },
            started: async (_id, started) => {
                row = { ...row, started };
            },
            isOn: async () => on,
            allowed: async () => true,
            activate: async () => {
                on = true;
                calls.push("on");
            },
            deactivate: async () => {
                on = false;
                calls.push("off");
            }
        };
        return {
            calls,
            look: async (next?: ReturnType<typeof tv>) => {
                if (next) now = next;
                await followTvs(ports, "install");
            },
            set: (value: boolean) => {
                on = value;
            }
        };
    }

    it("turns on with play, off with pause, and on again", async () => {
        const world = setup();
        await world.look();
        await world.look();
        await world.look(tv("Netflix", "paused"));
        await world.look(tv("Netflix", "playing"));
        expect(world.calls).toEqual(["on", "off", "on"]);
    });

    it("stays off after being turned off by hand, until the next play", async () => {
        const world = setup();
        await world.look();
        world.set(false);
        await world.look();
        expect(world.calls).toEqual(["on"]);
    });

    it("leaves a scene somebody else turned on", async () => {
        const world = setup();
        world.set(true);
        await world.look();
        await world.look(tv("Netflix", "stopped"));
        expect(world.calls).toEqual([]);
    });
});
