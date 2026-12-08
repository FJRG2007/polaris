/**
 * Every recommended app must have a real, secure link on each platform it is
 * offered on, and only on the platforms it exists for.
 */

import { describe, expect, it } from "vitest";
import { AUTHENTICATOR_APPS, appsFor } from "@/lib/authenticator/catalog";

const ids = (platform: "ios" | "android" | "desktop") => appsFor(platform).map((entry) => entry.app.id);

describe("authenticator catalog", () => {
    it("offers every app but Aegis on iOS", () => {
        expect(ids("ios")).toEqual(["google", "microsoft", "proton", "twofas", "authy", "ente"]);
    });

    it("offers every app on Android", () => {
        expect(ids("android")).toHaveLength(AUTHENTICATOR_APPS.length);
        expect(ids("android")).toContain("aegis");
    });

    it("offers only the apps with a computer page on desktop", () => {
        expect(ids("desktop")).toEqual(["proton", "twofas"]);
    });

    it("gives every offered app an https link to the right store", () => {
        for (const { href } of appsFor("ios")) expect(href).toMatch(/^https:\/\/apps\.apple\.com\//);
        for (const { href } of appsFor("android")) {
            expect(href).toMatch(/^https:\/\/play\.google\.com\/store\/apps\/details\?id=/);
        }
        for (const { href } of appsFor("desktop")) expect(href).toMatch(/^https:\/\//);
    });

    it("gives every app a logo under the brands folder", () => {
        for (const app of AUTHENTICATOR_APPS) expect(app.logo).toMatch(/^\/logos\/brands\/[\w-]+\.svg$/);
    });

    it("lists each app once", () => {
        const all = AUTHENTICATOR_APPS.map((app) => app.id);
        expect(new Set(all).size).toBe(all.length);
    });
});
