/**
 * Waking a Polaris TV that does not take what it was sent: who is asked to
 * switch it on and open the app, when, and what is said when nothing can.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
    address: "192.0.2.20",
    placeTvs: [] as { id: string; name: string; address: string }[],
    power: vi.fn(async (): Promise<{ error?: string } | null> => ({}))
}));

vi.mock("@/lib/mcp/acting-user", () => ({ actingUser: async (id: string) => ({ id }) }));
vi.mock("@/lib/tv/update-requests", () => ({
    listTvs: async () => [{ id: "key", name: "Living room", address: world.address }]
}));
vi.mock("@/lib/app-extensions/registry", () => ({
    appTvs: async () => ({ tvs: world.placeTvs, network: false }),
    powerOnAppTv: world.power
}));

const { ShowRegistry } = await import("@/lib/tv/show/shows");
const { reachTv } = await import("@/lib/tv/show/reach-tv");

const registry = () => new ShowRegistry();
const put = (shows: InstanceType<typeof ShowRegistry>) =>
    shows.create({
        userId: "owner",
        keyId: "key",
        tvName: "Living room",
        title: "A game",
        content: { kind: "screen" }
    })!;

beforeEach(() => {
    vi.useFakeTimers();
    world.placeTvs = [{ id: "place", name: "Other name", address: world.address }];
    world.power.mockReset();
    world.power.mockResolvedValue({});
});

async function reach(shows: InstanceType<typeof ShowRegistry>, show: ReturnType<typeof put>) {
    const done = reachTv(shows, show);
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
}

describe("a TV that does not take what it was sent", () => {
    it("is switched on and has the Polaris app opened", async () => {
        const shows = registry();
        await reach(shows, put(shows));
        expect(world.power).toHaveBeenCalledWith({ id: "owner" }, "place", "Polaris TV");
    });

    it("is left alone when it takes the show by itself", async () => {
        const shows = registry();
        const show = put(shows);
        shows.claim(show.id, "key");
        await reach(shows, show);
        expect(world.power).not.toHaveBeenCalled();
    });

    it("is found by a name only one TV goes by when no address matches", async () => {
        world.placeTvs = [{ id: "named", name: "living room", address: "192.0.2.99" }];
        const shows = registry();
        await reach(shows, put(shows));
        expect(world.power).toHaveBeenCalledWith({ id: "owner" }, "named", "Polaris TV");
    });

    it("is offered again under a new id once it was collected and not opened", async () => {
        const shows = registry();
        const show = put(shows);
        const first = show.id;
        expect(shows.offer("key")?.id).toBe(first);
        await reach(shows, show);
        expect(show.id).not.toBe(first);
        expect(shows.offer("key")?.id).toBe(show.id);
        expect(shows.get(first)).toBeNull();
    });

    it("says it is not connected when Polaris cannot reach it", async () => {
        world.placeTvs = [];
        const shows = registry();
        const show = put(shows);
        await reach(shows, show);
        expect(world.power).not.toHaveBeenCalled();
        shows.sweep(Date.now() + 60_000);
        expect(show.reason).toBe("notLinked");
    });

    it("says it could not be woken when the switch-on fails", async () => {
        world.power.mockResolvedValue({ error: "The TV did not come on." });
        const shows = registry();
        const show = put(shows);
        await reach(shows, show);
        shows.sweep(Date.now() + 60_000);
        expect(show.reason).toBe("cannotWake");
    });
});
