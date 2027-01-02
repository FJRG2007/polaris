/**
 * A Nuki busy with the last action answers 423 for a few seconds. A press that
 * arrives then is tried again once the lock is free instead of being dropped,
 * and a press of a door already being opened joins the one on its way.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import * as nuki from "../../../places/src/lib/integrations/nuki-api";

function answer(status: number): Response {
    return new Response(status === 204 ? null : "{}", { status });
}

afterEach(() => vi.unstubAllGlobals());

describe("an action on a busy Nuki", () => {
    it("is tried again until the lock takes it", async () => {
        const statuses = [423, 423, 204];
        const fetched = vi.fn(async () => answer(statuses.shift()!));
        vi.stubGlobal("fetch", fetched);
        const paused: number[] = [];
        await nuki.performAction("t", "1", 3, 0, async (ms) => void paused.push(ms));
        expect(fetched).toHaveBeenCalledTimes(3);
        expect(paused).toEqual(nuki.BUSY_RETRIES_MS.slice(0, 2));
    });

    it("gives up with the lock's refusal once it stays busy", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => answer(423)));
        await expect(nuki.performAction("t", "1", 3, 0, async () => undefined)).rejects.toMatchObject({
            kind: "busy"
        });
    });

    it("does not retry a refusal that is not about being busy", async () => {
        const fetched = vi.fn(async () => answer(400));
        vi.stubGlobal("fetch", fetched);
        await expect(nuki.performAction("t", "1", 3, 0, async () => undefined)).rejects.toMatchObject({
            kind: "refused"
        });
        expect(fetched).toHaveBeenCalledTimes(1);
    });
});

describe("pressing a door that is already being opened", () => {
    it("sends one action, and every press waits for it", async () => {
        const { nukiWebDriver } = await import("../../../places/src/lib/drivers/nuki-web");
        let finish: () => void = () => undefined;
        const fetched = vi.fn(
            () =>
                new Promise<Response>((resolve) => {
                    finish = () => resolve(answer(204));
                })
        );
        vi.stubGlobal("fetch", fetched);
        const door = { externalId: "17988169541", kind: "lock" } as never;
        const presses = [1, 2, 3].map(() => nukiWebDriver.act({ token: "t" }, door, "unlatch"));
        await vi.waitFor(() => expect(fetched).toHaveBeenCalledTimes(1));
        finish();
        await Promise.all(presses);
        expect(fetched).toHaveBeenCalledTimes(1);
        const again = nukiWebDriver.act({ token: "t" }, door, "unlatch");
        await vi.waitFor(() => expect(fetched).toHaveBeenCalledTimes(2));
        finish();
        await again;
    });
});
