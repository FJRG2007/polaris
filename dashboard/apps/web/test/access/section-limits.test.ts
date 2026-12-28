/**
 * Screens an access limit rules out are not offered: the rail, the phone drawer
 * and search follow the guard of the page behind them.
 */

import { describe, expect, it, vi } from "vitest";
import { APP_SECTIONS, sectionOffered } from "@/lib/apps";
import { deniedSectionLimits } from "@/lib/app-access";
import { navigationEntries } from "@/lib/search/entries";
import { SCOPABLE_APPS, type ResolvedScope } from "@polaris/core";

const gate = { isAdmin: false, held: ["home.manage", "system.manage"], installed: [] };
const places = () => APP_SECTIONS.home ?? [];
const limitedTo = (...features: string[]): ResolvedScope => new Map([["place-1", new Set(features)]]);
const denied = (limit: ResolvedScope | null) =>
    deniedSectionLimits({ isAdmin: false, can: async () => true, limitScope: async (app) => (app === "places" ? limit : null) });
const hidden = async (limit: ResolvedScope | null) => {
    const limited = await denied(limit);
    return places()
        .filter((section) => !sectionOffered(section, { ...gate, limited }))
        .map((section) => section.href)
        .sort();
};

const HOUSE = ["/places/devices/accounts", "/places/people", "/places/settings"];
const RECORDINGS = ["/places/alerts", "/places/clips", "/places/events", "/places/timeline"];

describe("Places screens under an access limit", () => {
    it("names only features a limit can hold", () => {
        const named = places().flatMap((section) => (section.limitFeature ? [section.limitFeature] : []));
        expect(named.length).toBe(HOUSE.length + RECORDINGS.length);
        for (const one of named) expect([...SCOPABLE_APPS.places.features, "house"].map((feature) => `places.${feature}`)).toContain(one);
    });

    it("hides nothing from somebody with no limit", async () => {
        expect(await hidden(null)).toEqual([]);
    });

    it("hides the recorded and the whole-house screens from a limit without recordings", async () => {
        expect(await hidden(limitedTo("view"))).toEqual([...RECORDINGS, ...HOUSE].sort());
    });

    it("keeps the recorded screens when one place holds recordings", async () => {
        const limit = new Map([
            ["place-1", new Set(["view"])],
            ["place-2", new Set(["view", "recordings"])]
        ]);
        expect(await hidden(limit)).toEqual(HOUSE);
    });

    it("leaves them out of search too", async () => {
        const limited = await denied(limitedTo("view"));
        const hrefs = navigationEntries(false, ["home"], { ...gate, limited }).map((entry) => entry.href);
        expect(hrefs).toContain("/places/cameras");
        for (const href of [...RECORDINGS, ...HOUSE]) expect(hrefs).not.toContain(href);
    });

    it("reads each app's limit once, and asks nothing for an administrator or a role preview", async () => {
        const limitScope = vi.fn(async () => limitedTo("view"));
        const can = async () => true;
        await deniedSectionLimits({ isAdmin: false, can, limitScope });
        expect(limitScope.mock.calls).toEqual([["places"]]);
        limitScope.mockClear();
        expect(await deniedSectionLimits({ isAdmin: true, can, limitScope })).toEqual([]);
        expect(await deniedSectionLimits({ isAdmin: false, can })).toEqual([]);
        expect(limitScope).not.toHaveBeenCalled();
    });
});
