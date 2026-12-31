/**
 * An Android TV's own remote is pushed, not polled for (BUG-0518): what the TV
 * says on the held connection, to an automation trigger.
 */

import { describe, expect, it, vi } from "vitest";
import { listenIntoEngine } from "../helpers/push-engine";

const tv = vi.hoisted(() => ({
    on: false,
    connections: 0,
    keys: [] as number[],
    say: () => {}
}));

vi.mock("@/lib/cast/android-tv", async (original) => ({
    ...(await original<typeof import("@/lib/cast/android-tv")>()),
    openRemote: async () => {
        tv.connections += 1;
        const listeners = new Set<() => void>();
        tv.say = () => listeners.forEach((listener) => listener());
        return {
            key: (code: number) => tv.keys.push(code),
            status: () => ({ on: tv.on, volume: null, app: null, model: "Fixture TV" }),
            features: () => 0,
            alive: () => true,
            onChange: (listener: () => void) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
            close: () => undefined
        };
    }
}));
vi.mock("@polaris/app-host", async () => ({
    host: { tvControl: await import("@/lib/cast/tv-control") }
}));

const { androidTvDriver, rokuDriver } = await import("@polaris-app/places/src/lib/drivers/tv");

const credentials = { host: "192.168.1.20", cert: "cert", key: "key" };

describe("a listened-to Android TV", () => {
    it("fires the trigger from the push alone, over one connection, keys included", async () => {
        const run = await listenIntoEngine(androidTvDriver, credentials, { deviceId: "tv" });
        await vi.waitFor(() => expect(run.covered).toEqual([true]));

        tv.on = true;
        tv.say();
        await vi.waitFor(() => expect(run.fired).toEqual([["off", "on"]]));

        await androidTvDriver.act(
            credentials,
            { externalId: "tv" } as never,
            "turn-off",
            undefined
        );
        expect(tv.keys).toHaveLength(1);
        expect(tv.connections).toBe(1);

        run.stop.abort();
        await run.done;
    });

    it("leaves a Roku to be polled, and says why", () => {
        expect(rokuDriver.listen).toBeUndefined();
        expect(rokuDriver.polledBecause).toContain("only answers when asked");
    });
});
