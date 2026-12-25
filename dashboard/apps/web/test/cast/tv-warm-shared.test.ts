/** The device watch and the remote are bundled apart, and must still share one connection to a TV. */

import { describe, expect, it, vi } from "vitest";

const key = vi.fn();
const openRemote = vi.fn(async () => ({
    key,
    status: () => ({ on: true }),
    features: () => 0,
    alive: () => true,
    close: () => undefined
}));

vi.mock("@/lib/cast/android-tv", async (original) => ({
    ...(await original<typeof import("@/lib/cast/android-tv")>()),
    openRemote
}));

const target = { protocol: "androidtv", address: "192.168.1.20", cert: "c", key: "k" } as const;

describe("the warm connection to an Android TV", () => {
    it("is one connection across two copies of the module", async () => {
        const watch = await import("@/lib/cast/tv-control");
        vi.resetModules();
        const remote = await import("@/lib/cast/tv-control");
        expect(remote).not.toBe(watch);

        await watch.tvRead(target);
        await remote.tvPress(target, "ok");
        await remote.tvPress(target, "up");

        expect(openRemote).toHaveBeenCalledTimes(1);
        expect(key).toHaveBeenCalledTimes(2);
    });
});
