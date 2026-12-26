import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    placeDevice: { findFirst: vi.fn() },
    apiKey: { findMany: vi.fn() }
}));
const sharing = vi.hoisted(() => ({
    requireDeviceControl: vi.fn(),
    placesReach: vi.fn(),
    countDeviceUse: vi.fn()
}));
const actingUser = vi.hoisted(() => vi.fn());

vi.mock("@polaris/db", async (original) => ({ ...(await original<object>()), prisma: db }));
// The dashboard services this reads through, as the running dashboard provides them.
vi.mock("@polaris/app-host", async () => ({
    host: {
        tvPlayback: await import("@/lib/tv/playing/service"),
        mcp: { actingUser }
    }
}));
vi.mock("../../../places/src/lib/drivers/tv", () => ({ ANDROID_TV: "androidtv" }));
vi.mock("../../../places/src/lib/sharing", () => sharing);
const requireNearby = vi.hoisted(() => vi.fn());
vi.mock("../../../places/src/lib/nearby", () => ({ requireNearby }));
vi.mock("../../../places/src/lib/device-accounts", () => ({
    listAccountAddresses: async () => [{ id: "acc", addresses: [{ value: "192.168.1.20" }] }]
}));

import { tvPlaying } from "@/lib/tv/playing/service";
import { commandNowPlaying, readNowPlaying } from "../../../places/src/lib/now-playing";

const viewer = { id: "viewer" } as never;
const session = {
    app: "com.example.video",
    appName: "Video",
    title: "A film",
    subtitle: "",
    state: "paused" as const,
    positionMs: 5_000,
    durationMs: 60_000,
    speed: 0,
    ageMs: 0,
    actions: ["play" as const],
    artworkId: null
};

beforeEach(() => {
    vi.clearAllMocks();
    db.placeDevice.findFirst.mockResolvedValue({
        account: { id: "acc", connection: "androidtv" }
    });
    db.apiKey.findMany.mockResolvedValue([{ id: "key", userId: "owner" }]);
    actingUser.mockResolvedValue({ id: "owner" });
    sharing.requireDeviceControl.mockResolvedValue(null);
    sharing.placesReach.mockResolvedValue({ everything: true, devices: new Map() });
    tvPlaying.report("key", session);
});

describe("now playing on a television of Places", () => {
    it("shows what the Polaris TV at that address plays", async () => {
        await expect(readNowPlaying(viewer, "install", "tv1", null)).resolves.toMatchObject({
            title: "A film",
            positionMs: 5_000
        });
        expect(db.apiKey.findMany.mock.calls[0]![0].where.lastUsedIp).toBe("192.168.1.20");
    });

    it("says nothing to somebody who may not operate the television", async () => {
        sharing.requireDeviceControl.mockRejectedValue(new Error("You cannot operate that"));
        await expect(readNowPlaying(viewer, "install", "tv1", null)).rejects.toThrow();
        await expect(
            commandNowPlaying(viewer, "install", "tv1", { name: "play", app: session.app })
        ).rejects.toThrow();
        await expect(tvPlaying.collect("key", 0)).resolves.toEqual([]);
    });

    it("ignores a TV whose owner does not reach that television", async () => {
        sharing.placesReach.mockResolvedValue({ everything: false, devices: new Map() });
        await expect(readNowPlaying(viewer, "install", "tv1", null)).resolves.toBeNull();
    });

    it("sends the press to the TV", async () => {
        await expect(
            commandNowPlaying(viewer, "install", "tv1", { name: "play", app: session.app })
        ).resolves.toBe(true);
        await expect(tvPlaying.collect("key", 0)).resolves.toHaveLength(1);
    });

    it("checks a fenced press against where the browser says it is", async () => {
        sharing.requireDeviceControl.mockResolvedValue({
            id: "grant",
            subjectType: "place.device",
            subjectId: "tv1",
            nearbyMeters: 100
        });
        requireNearby.mockRejectedValue(new Error("not there"));
        const where = { latitude: 1, longitude: 2, accuracy: 10 };
        const press = { name: "play" as const, app: session.app };
        await expect(commandNowPlaying(viewer, "install", "tv1", press, where)).rejects.toThrow();
        expect(requireNearby.mock.calls[0]![2]).toEqual(where);
        await expect(tvPlaying.collect("key", 0)).resolves.toEqual([]);
    });

    it("finds nothing on a TV that is not an Android TV", async () => {
        db.placeDevice.findFirst.mockResolvedValue({ account: { id: "acc", connection: "roku" } });
        await expect(readNowPlaying(viewer, "install", "tv1", null)).resolves.toBeNull();
    });
});
