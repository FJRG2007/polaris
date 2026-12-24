/** A Roku that refuses network control says so for everything it is asked to do. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { tvLaunch, tvPower, tvPress, tvRead, tvText } from "@/lib/cast/tv-control";

const target = { protocol: "roku", address: "192.168.1.20" } as const;
const APPS = '<apps><app id="12">Netflix</app></apps>';

afterEach(() => vi.unstubAllGlobals());

describe("a Roku set to refuse remote control", () => {
    it.each([
        ["a key", () => tvPress(target, "home")],
        ["text", () => tvText(target, "a")],
        ["power", () => tvPower(target, true)],
        ["an app", () => tvLaunch(target, "Netflix")]
    ])("explains it for %s", async (_what, ask) => {
        vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) =>
            init?.method === "POST" ? new Response(null, { status: 403 }) : new Response(APPS)
        );
        await expect(ask()).rejects.toMatchObject({
            kind: "refused",
            message: expect.stringContaining("Network access")
        });
    });

    it("explains it when even the list of apps is refused", async () => {
        vi.stubGlobal("fetch", async () => new Response(null, { status: 403 }));
        await expect(tvLaunch(target, "Netflix")).rejects.toMatchObject({ kind: "refused" });
        await expect(tvRead(target)).rejects.toMatchObject({
            kind: "refused",
            message: expect.stringContaining("Network access")
        });
    });

    it("is not blamed when the TV is away", async () => {
        vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("fetch failed")));
        await expect(tvPower(target, true)).rejects.toMatchObject({ kind: "unreachable" });
        await expect(tvRead(target)).rejects.toMatchObject({ kind: "unreachable" });
    });
});
