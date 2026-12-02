/**
 * An update steps back for any installed app with people working in it, not
 * only for the one point-of-sale app core used to read by name: a second one
 * answers through the same hook, and an uninstalled one is not asked.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppExtension } from "@/lib/app-extensions/types";

const fake = vi.hoisted(() => ({
    extensions: [] as AppExtension[],
    installed: new Set<string>(),
    lookupFails: false
}));
vi.mock("@/lib/app-extensions/installed", () => ({ installedExtensions: () => fake.extensions }));
vi.mock("@/lib/apps/install-presence", () => ({
    isAppInstalled: async (id: string) => {
        if (fake.lookupFails) throw new Error("database down");
        return fake.installed.has(id);
    }
}));
vi.mock("@/lib/app-bundles/code", () => ({ withBundleSlot: (slot: unknown) => slot, bundleClientUrl: () => null }));

const { appsBusyNow, appActivitySamples } = await import("@/lib/app-extensions/registry");

const NOW = new Date(2026, 10, 20, 21, 0);

function pos(id: string, busy: boolean, samples: Date[] = []): AppExtension {
    return { id, busyNow: async () => busy, activitySamples: async () => samples };
}

beforeEach(() => {
    fake.extensions = [];
    fake.installed = new Set();
    fake.lookupFails = false;
});

describe("apps holding an update back", () => {
    it("asks every installed app that offers it", async () => {
        fake.extensions = [pos("hospitality", false), pos("other-till", true)];
        fake.installed = new Set(["hospitality", "other-till"]);
        expect(await appsBusyNow(NOW)).toBe(true);
    });

    it("leaves out an app that is not installed", async () => {
        fake.extensions = [pos("other-till", true)];
        expect(await appsBusyNow(NOW)).toBe(false);
    });

    it("keeps asking when what is installed cannot be read", async () => {
        fake.extensions = [pos("other-till", true)];
        fake.lookupFails = true;
        expect(await appsBusyNow(NOW)).toBe(true);
    });

    it("rejects when an app's own read fails, so the caller decides", async () => {
        fake.extensions = [{ id: "broken", busyNow: async () => Promise.reject(new Error("gone")) }];
        fake.installed = new Set(["broken"]);
        await expect(appsBusyNow(NOW)).rejects.toThrow("gone");
    });

    it("pools every installed app's moments for the quiet hour", async () => {
        const a = new Date(2026, 10, 19, 22);
        const b = new Date(2026, 10, 19, 23);
        fake.extensions = [pos("hospitality", false, [a]), pos("other-till", false, [b]), pos("gone", false, [NOW])];
        fake.installed = new Set(["hospitality", "other-till"]);
        expect(await appActivitySamples(new Date(2026, 10, 6), 100)).toEqual([a, b]);
    });
});
