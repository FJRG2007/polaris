/** A TV still starting up accepts the connection before it says whether it is on. */

import { describe, expect, it, vi } from "vitest";

const key = vi.fn();
let on: boolean | null = null;

vi.mock("@/lib/cast/android-tv", async (original) => ({
    ...(await original<typeof import("@/lib/cast/android-tv")>()),
    openRemote: async () => ({
        key,
        status: () => ({ on }),
        alive: () => true,
        close: () => undefined
    })
}));

const { tvPower } = await import("@/lib/cast/tv-control");
const target = { protocol: "androidtv", address: "192.168.1.20", cert: "c", key: "k" } as const;

describe("switching on an Android TV", () => {
    it("counts one that has not said its power yet as not answering, then switches it", async () => {
        await expect(tvPower(target, true)).rejects.toMatchObject({ kind: "unreachable" });
        expect(key).not.toHaveBeenCalled();
        on = false;
        await tvPower(target, true);
        expect(key).toHaveBeenCalledTimes(1);
    });
});
