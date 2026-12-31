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

describe("the bridge Electron hands the page", () => {
    // contextBridge freezes what it exposes. A Proxy over it that returns a
    // wrapped nested object throws on read, which took every page down.
    function frozenBridge() {
        return Object.freeze({
            version: "0.1.216",
            editing: Object.freeze({ copy: () => undefined, onChange: () => () => undefined }),
            hosts: Object.freeze({ status: () => undefined }),
            notify: () => undefined
        });
    }

    it("reads every property of a frozen bridge without throwing", async () => {
        const bridge = answering(frozenBridge());
        expect(() => bridge.editing).not.toThrow();
        expect(bridge.version).toBe("0.1.216");
        await expect(bridge.editing.copy()).resolves.toBeUndefined();
        await expect(bridge.hosts.status()).resolves.toBeUndefined();
        expect(typeof bridge.editing.onChange()).toBe("function");
        expect(Object.keys(bridge)).toEqual(["version", "editing", "hosts", "notify"]);
    });

    it("is never a Proxy, whose rules a frozen target breaks", () => {
        const target = frozenBridge();
        const bridge = answering(target);
        expect(bridge).not.toBe(target);
        expect(Object.isFrozen(bridge)).toBe(false);
        expect(answering(target)).toBe(bridge);
    });
});
