/**
 * Switching a television on for something sent to it: the power press, then the
 * app when one is named, each as Places' own buttons would do it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const operate = vi.hoisted(() => vi.fn(async (): Promise<{ error?: string }> => ({})));

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("../../../places/src/lib/access", () => ({
    homeInstall: async () => ({ id: "install" }),
    managesHome: async () => true
}));
vi.mock("../../../places/src/lib/sharing", () => ({}));
vi.mock("../../../places/src/lib/reach-view", () => ({}));
vi.mock("../../../places/src/lib/device-accounts", () => ({}));
vi.mock("../../../places/src/lib/drivers/tv", () => ({ ANDROID_TV: "androidtv" }));
vi.mock("../../../places/src/lib/device-operation", () => ({ operateFromBrowser: operate }));

const { powerOnTv } = await import("../../../places/src/lib/tv-addresses");
const viewer = { id: "owner" } as never;

beforeEach(() => {
    operate.mockReset();
    operate.mockResolvedValue({});
});

describe("powerOnTv", () => {
    it("opens the named app once the TV is on", async () => {
        expect(await powerOnTv(viewer, "tv", "Polaris TV")).toEqual({});
        expect(operate.mock.calls.map((call: unknown[]) => [call[3], call[4]])).toEqual([
            ["turn-on", undefined],
            ["launch", { action: "launch", app: "Polaris TV" }]
        ]);
    });

    it("opens nothing on a TV that did not come on", async () => {
        operate.mockResolvedValue({ error: "The TV did not come on." });
        expect(await powerOnTv(viewer, "tv", "Polaris TV")).toEqual({
            error: "The TV did not come on."
        });
        expect(operate).toHaveBeenCalledTimes(1);
    });
});
