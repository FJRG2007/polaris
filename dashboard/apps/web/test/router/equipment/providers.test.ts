/**
 * The makes the add-equipment dialog offers: one row per driver, no row
 * without one, and each row's mark a file that is really there.
 */

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { defaultPort, EQUIPMENT_KINDS } from "@/lib/router/equipment/schema";
import { EQUIPMENT_PROVIDERS, providerOf } from "@/lib/router/equipment/providers";

const PUBLIC = join(__dirname, "../../../public");

describe("equipment providers", () => {
    it("lists every driver once and nothing without a driver", () => {
        expect(EQUIPMENT_PROVIDERS.map((one) => one.kind).sort()).toEqual(
            [...EQUIPMENT_KINDS].sort()
        );
    });

    it("draws each make with a mark that exists", () => {
        for (const provider of EQUIPMENT_PROVIDERS) {
            const file = join(PUBLIC, provider.logo);
            expect(existsSync(file), provider.logo).toBe(true);
            expect(readFileSync(file, "utf8")).toMatch(/^<svg[^>]*>/);
        }
    });

    it("reads each driver's default port from its row", () => {
        expect(defaultPort("routeros", "https")).toBe(443);
        expect(defaultPort("routeros", "http")).toBe(80);
        expect(defaultPort("unifi", "https")).toBe(8443);
        expect(defaultPort("unifi", "http")).toBe(8080);
        for (const kind of EQUIPMENT_KINDS) expect(providerOf(kind).kind).toBe(kind);
    });

    it("has every row's copy in both languages", () => {
        for (const locale of ["en-US", "es-ES"]) {
            const messages = JSON.parse(
                readFileSync(join(__dirname, `../../../messages/${locale}/router.json`), "utf8")
            ) as {
                equipment: {
                    providerCopy: Record<string, Record<string, string>>;
                    roleNames: Record<string, string>;
                };
            };
            for (const provider of EQUIPMENT_PROVIDERS) {
                expect(
                    Object.keys(messages.equipment.providerCopy[provider.kind] ?? {}).sort()
                ).toEqual(["body", "hostHint", "userHint"]);
                expect(messages.equipment.roleNames[provider.role]).toBeTruthy();
            }
        }
    });
});
