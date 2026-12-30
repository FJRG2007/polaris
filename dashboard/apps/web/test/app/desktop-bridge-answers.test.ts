/**
 * An older desktop app can answer a call with nothing where the dashboard
 * expects a promise. The bridge turns that into a settled promise, so a page
 * that chains `.catch` on it keeps drawing.
 */

import { describe, expect, it } from "vitest";
import { answering } from "@/lib/desktop-bridge";

describe("the desktop bridge", () => {
    it("answers a settled promise for a call that returned nothing, nested ones too", async () => {
        const bridge = answering({ hosts: { status: () => undefined }, notify: () => undefined });
        await expect(bridge.hosts.status().catch(() => null)).resolves.toBeUndefined();
        await expect((bridge.notify() as unknown as Promise<void>).catch(() => null)).resolves.toBeUndefined();
    });

    it("passes real answers and subscriptions through untouched", async () => {
        const stop = () => undefined;
        const bridge = answering({ version: "1.0.0", check: async () => 7, size: () => 3, onReady: () => stop });
        expect(bridge.version).toBe("1.0.0");
        await expect(bridge.check()).resolves.toBe(7);
        expect(bridge.size()).toBe(3);
        expect(bridge.onReady()).toBe(stop);
    });

    it("is the same object every time it is asked for", () => {
        const target = { hosts: {} };
        expect(answering(target)).toBe(answering(target));
        expect(answering(target).hosts).toBe(answering(target).hosts);
    });
});
