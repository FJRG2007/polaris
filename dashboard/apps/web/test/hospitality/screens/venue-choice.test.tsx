// @vitest-environment jsdom
/**
 * BUG-0194: the venue picked in the app bar drives every hospitality screen.
 * The screens ask for the venue the address names, else this account's last
 * pick in this tab, then on this browser, else the server's first; a linked device never takes either
 * and stays on its own venue. What a screen kept is kept per venue, so a
 * switch never draws the other venue's floor while the new one loads.
 */

import fs from "node:fs";
import path from "node:path";
import { freshWebStorage } from "../../helpers/memory-storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris-app/hospitality/src/screens/connection", () => ({
    reportReach: () => undefined
}));
vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));

const { chosenVenue, rememberVenue, venueHref, VENUE_KEY_ATTRIBUTE } =
    await import("@polaris-app/hospitality/src/screens/venue-choice");
const { pickVenue, venueMemoryKey } =
    await import("@polaris-app/hospitality/src/model/venue-choice");
const { readCache, writeCache } = await import("@polaris-app/hospitality/src/screens/i18n");

const A = "0190f0a0-0000-7000-8000-00000000000a";
const B = "0190f0a0-0000-7000-8000-00000000000b";
const KEY = venueMemoryKey("user-1");

/** The dashboard's frame, as the page draws it; a linked device's page has none. */
function dashboard(on: boolean) {
    document.body.innerHTML = on ? `<div ${VENUE_KEY_ATTRIBUTE}="${KEY}"></div>` : "<div></div>";
}

function at(search: string) {
    window.history.replaceState(null, "", `/hospitality/kitchen${search}`);
}

beforeEach(() => {
    freshWebStorage();
    dashboard(true);
    at("");
});
afterEach(() => {
    document.body.innerHTML = "";
});

describe("the venue the screens ask for", () => {
    it("is the one in the address, over the one remembered on this browser", () => {
        window.localStorage.setItem(KEY, JSON.stringify(A));
        at(`?venue=${B}`);
        expect(chosenVenue()).toBe(B);
    });

    it("is the remembered one when the address names none, and the server's first with neither", () => {
        expect(chosenVenue()).toBeNull();
        window.localStorage.setItem(KEY, JSON.stringify(A));
        expect(chosenVenue()).toBe(A);
        // Another account on the same browser keeps its own.
        window.localStorage.setItem(venueMemoryKey("user-2"), JSON.stringify(B));
        expect(chosenVenue()).toBe(A);
    });

    it("ignores an address that is not a venue id, instead of sending it to the server", () => {
        at("?venue=../../etc");
        expect(chosenVenue()).toBeNull();
        expect(
            pickVenue({ device: false, param: "1 OR 1=1", remembered: null, legacy: null })
        ).toBeNull();
    });

    it("is never the switcher's on a linked device, which keeps to its own venue", () => {
        dashboard(false);
        window.localStorage.setItem(KEY, JSON.stringify(A));
        at(`?venue=${B}`);
        expect(chosenVenue()).toBeNull();
        expect(pickVenue({ device: true, param: B, remembered: A, legacy: null })).toBeNull();
    });

    it("is remembered per account when picked, and the address of a screen carries it", () => {
        rememberVenue(B);
        expect(window.localStorage.getItem(KEY)).toBe(JSON.stringify(B));
        expect(chosenVenue()).toBe(B);
        expect(venueHref("/hospitality/till", "?new=venue&x=1", A)).toBe(
            `/hospitality/till?x=1&venue=${A}`
        );
    });

    it("is this tab's own pick before the browser's, so two tabs on two venues keep apart", () => {
        // Tab B picked Bar Playa last, which is now the browser's pick; this tab picked Bar Centro.
        window.localStorage.setItem(KEY, JSON.stringify(B));
        window.sessionStorage.setItem(KEY, JSON.stringify(A));
        expect(chosenVenue()).toBe(A);
        // A tab that never picked starts on the browser's last one.
        window.sessionStorage.clear();
        expect(chosenVenue()).toBe(B);
        rememberVenue(A);
        expect(window.sessionStorage.getItem(KEY)).toBe(JSON.stringify(A));
        expect(
            pickVenue({
                device: false,
                param: null,
                tab: "not-a-venue",
                remembered: B,
                legacy: null
            })
        ).toBe(B);
    });

    it("keeps each venue's cached screens apart", () => {
        at(`?venue=${A}`);
        writeCache("service", { venue: "A" });
        at(`?venue=${B}`);
        expect(readCache("service")).toBeNull();
        writeCache("service", { venue: "B" });
        at(`?venue=${A}`);
        expect(readCache("service")).toEqual({ venue: "A" });
    });
});

describe("every screen asks for the chosen venue", () => {
    const screens = path.resolve(__dirname, "../../../../hospitality/src/screens");
    const files = fs.readdirSync(screens).filter((name) => name.endsWith(".tsx"));

    it("reads it through chosenVenue, never from a tab-scoped cache of its own", () => {
        const offenders = files.filter((name) =>
            /readCache<string>\("venue"\)|writeCache\("venue"/.test(
                fs.readFileSync(path.join(screens, name), "utf8")
            )
        );
        expect(offenders).toEqual([]);
    });

    it.each([
        "service",
        "kitchen",
        "expo",
        "calling",
        "delivery",
        "reservations",
        "till",
        "clock",
        "customers",
        "devices"
    ])("%s-screen sends chosenVenue() as its venueId", (name) => {
        const source = fs.readFileSync(path.join(screens, `${name}-screen.tsx`), "utf8");
        expect(source).toMatch(/venueId: chosenVenue\(\)/);
    });

    it("reports, stock and the menu start from it too", () => {
        for (const name of [
            "reports-screen",
            "stock-screen",
            "menu-screen",
            "customer-display",
            "settings-screen"
        ]) {
            expect(fs.readFileSync(path.join(screens, `${name}.tsx`), "utf8"), name).toContain(
                "chosenVenue()"
            );
        }
    });
});
