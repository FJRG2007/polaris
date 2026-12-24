// @vitest-environment jsdom
/**
 * A device's pages on its plugin's page: a later page shows each paged setting
 * under its own key, a change made there is stored at `key@N`, and the desktop
 * app's answers to a page request are read into what the screen can say.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { readPluginManifest, readPluginSettingValues } from "@polaris/core/device-plugins";

vi.mock("@/components/i18n/i18n-provider", () => ({ useLocale: () => "en-US", useTranslations: () => (key: string) => key }));

const { pageView, pagePatch } = await import("@/app/(app)/account/plugins/plugin-pages");
const { changePluginPages } = await import("@/lib/device-plugins-client");

const manifest = readPluginManifest(JSON.parse(readFileSync(join(process.cwd(), "../../../clients/device-plugins/hercules-stream100/manifest.json"), "utf8")))!;
const values = { ...readPluginSettingValues(manifest.settings, {}), button1: "device:discord.mute", "@pages": 2, "button1@2": "device:page.previous" };

describe("a page's view and changes", () => {
    it("shows the first page as stored, and a later page's own value under the setting's key", () => {
        expect(pageView(manifest.settings, values, 1)).toBe(values);
        const second = pageView(manifest.settings, values, 2);
        expect(second.button1).toBe("device:page.previous");
        // A setting that is not per page reads the same on every page.
        expect(second.enabled).toBe(values.enabled);
    });

    it("stores a change on a later page at key@N, and a setting that is not per page at its own key", () => {
        expect(pagePatch(manifest.settings, { button1: "device:page.next", enabled: false }, 3)).toEqual({ "button1@3": "device:page.next", enabled: false });
        expect(pagePatch(manifest.settings, { button1: "device:page.next" }, 1)).toEqual({ button1: "device:page.next" });
    });
});

describe("asking the desktop app to change pages", () => {
    const request = { op: "page-add" } as const;

    it("passes the new pages back, and reads each refusal into one the screen names", async () => {
        const answer = { ok: true, page: 3, values: { "@pages": 3 } };
        expect(await changePluginPages({ profile: vi.fn(async () => answer) } as never, "hercules-stream100", request)).toEqual(answer);
        for (const error of ["not-found", "full", "last", "name"] as const) {
            expect(await changePluginPages({ profile: vi.fn(async () => ({ ok: false, error })) } as never, "x", request)).toEqual({ ok: false, error });
        }
        expect(await changePluginPages({ profile: vi.fn(async () => ({ ok: false, error: "disk on fire" })) } as never, "x", request)).toEqual({ ok: false, error: "failed" });
    });

    it("says to update an app from before pages, and fails a broken or missing answer", async () => {
        expect(await changePluginPages(null, "x", request)).toEqual({ ok: false, error: "update" });
        expect(await changePluginPages({ profile: vi.fn(async () => ({ ok: false, error: "bad-request" })) } as never, "x", request)).toEqual({ ok: false, error: "update" });
        expect(await changePluginPages({ profile: vi.fn(async () => ({ page: "two" })) } as never, "x", request)).toEqual({ ok: false, error: "failed" });
        expect(await changePluginPages({ profile: vi.fn(async () => Promise.reject(new Error("closed"))) } as never, "x", request)).toEqual({ ok: false, error: "failed" });
    });
});
