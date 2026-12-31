import { describe, expect, it } from "vitest";
import { decodeGuardRule, encodeGuardRule } from "./waf.js";
import { edgeConfigForCopy, parseAppEdgeConfig } from "./edge-config.js";
import { VACANT_DOWN_PATH, vacantPage, vacantStateForPath } from "./vacant-page.js";
import {
    downPagePath,
    downPageWords,
    guardMaintenance,
    heldByMaintenance,
    maintenanceActive,
    maintenancePage,
    NO_MAINTENANCE,
    serviceMaintenanceSchema,
    type ServiceMaintenance
} from "./maintenance.js";

const NOW = Date.parse("2027-03-01T10:00:00Z");
const on = (change: Partial<ServiceMaintenance> = {}): ServiceMaintenance => ({
    ...NO_MAINTENANCE,
    enabled: true,
    ...change
});
/** What the guard reads out of the header the edge stamps. */
const carried = (value: ServiceMaintenance) =>
    decodeGuardRule(
        encodeGuardRule({
            deny: [],
            requireLogin: false,
            rules: [],
            maintenance: guardMaintenance(value, NOW)
        })
    ).maintenance;

describe("maintenance", () => {
    it("is off until somebody turns it on, and ends by itself", () => {
        expect(maintenanceActive(NO_MAINTENANCE, NOW)).toBe(false);
        expect(maintenanceActive(on(), NOW)).toBe(true);
        const until = "2027-03-01T11:00:00Z";
        expect(maintenanceActive(on({ until }), NOW)).toBe(true);
        expect(maintenanceActive(on({ until }), NOW + 3_600_000)).toBe(false);
    });

    it("reaches the guard whole, and says nothing on every other route", () => {
        const value = on({
            title: "Volvemos a las 12",
            message: "Cambiamos el <servidor>",
            until: "2027-03-01T11:00:00Z",
            allow: ["203.0.113.7", "2001:db8::/32"]
        });
        expect(carried(value)).toEqual({
            title: "Volvemos a las 12",
            message: "Cambiamos el <servidor>",
            until: (NOW + 3_600_000) / 1000,
            allow: ["203.0.113.7", "2001:db8::/32"]
        });
        expect(carried(NO_MAINTENANCE)).toBeUndefined();
    });

    it("turns everybody away but the addresses it names, until it ends", () => {
        const seconds = NOW / 1000;
        const rule = carried(on({ allow: ["203.0.113.0/24"], until: "2027-03-01T11:00:00Z" }));
        expect(heldByMaintenance(rule, "198.51.100.1", seconds)).toBe(true);
        expect(heldByMaintenance(rule, null, seconds)).toBe(true);
        expect(heldByMaintenance(rule, "203.0.113.9", seconds)).toBe(false);
        expect(heldByMaintenance(rule, "198.51.100.1", seconds + 3600)).toBe(false);
        // Nobody named is nobody let in, not everybody.
        expect(heldByMaintenance(carried(on()), "203.0.113.9", seconds)).toBe(true);
    });

    it("refuses an address that is not one", () => {
        expect(serviceMaintenanceSchema.safeParse({ allow: ["example.com"] }).success).toBe(false);
    });

    it("writes the owner's words as text, in the visitor's language around them", () => {
        const html = maintenancePage({
            maintenance: { title: "<b>Hi</b>", message: "", allow: [], until: NOW / 1000 },
            host: "shop.example.com",
            acceptLanguage: "es-ES",
            reference: "ref"
        });
        expect(html).toContain("&lt;b&gt;Hi&lt;/b&gt;");
        expect(html).not.toContain("<b>Hi");
        expect(html).toContain('lang="es-ES"');
        expect(html).toContain("shop.example.com está en mantenimiento.");
        expect(html).toContain("2027-03-01 10:00 UTC");
    });
});

describe("the stored settings", () => {
    it("keep the maintenance beside the rest, and lose only what is unreadable", () => {
        const stored = JSON.stringify({ challenge: "on", maintenance: on({ title: "Hi" }) });
        expect(parseAppEdgeConfig(stored).maintenance).toEqual(on({ title: "Hi" }));
        const broken = JSON.stringify({ challenge: "on", maintenance: { allow: 3 } });
        expect(parseAppEdgeConfig(broken)).toMatchObject({
            challenge: "on",
            maintenance: NO_MAINTENANCE
        });
    });

    it("start a copy on the air, with everything else the same", () => {
        const copy = parseAppEdgeConfig(
            edgeConfigForCopy(JSON.stringify({ challenge: "on", maintenance: on({ title: "Hi" }) }))
        );
        expect(copy).toMatchObject({
            challenge: "on",
            maintenance: { enabled: false, title: "Hi" }
        });
        expect(edgeConfigForCopy("{}")).toBe("{}");
    });
});

describe("the words of a service that is down", () => {
    it("travel in the error page's address and nowhere else", () => {
        const words = { title: "Vuelve luego", message: 'Llama al 900 "ñ" ->' };
        const path = downPagePath(words);
        expect(path).toMatch(/^[A-Za-z0-9/_-]+$/);
        expect(vacantStateForPath(path)).toBe("down");
        expect(downPageWords(path)).toEqual(words);
        expect(downPagePath({ title: "", message: "" })).toBe(VACANT_DOWN_PATH);
        expect(downPageWords(VACANT_DOWN_PATH)).toBeNull();
        expect(downPageWords(`${VACANT_DOWN_PATH}/%%%`)).toBeNull();
    });

    it("replace Polaris's own, escaped", () => {
        const html = vacantPage({
            reference: "ref",
            state: "down",
            words: { title: "", message: "<i>x</i>" }
        });
        expect(html).toContain("&lt;i&gt;x&lt;/i&gt;");
        expect(html).not.toContain("open it in Polaris");
    });
});
