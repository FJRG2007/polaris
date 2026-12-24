import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isSoftwareCompositing, SOFTWARE_COMPOSITING_ATTRIBUTE } from "@/shared/compositing";

describe("isSoftwareCompositing", () => {
    it("reads Chromium's software states as software", () => {
        expect(isSoftwareCompositing({ gpu_compositing: "disabled_software" })).toBe(true);
        expect(isSoftwareCompositing({ gpu_compositing: "unavailable_software" })).toBe(true);
        expect(isSoftwareCompositing({ gpu_compositing: "disabled_off" })).toBe(true);
    });

    it("leaves a composited card, and an unknown answer, alone", () => {
        expect(isSoftwareCompositing({ gpu_compositing: "enabled" })).toBe(false);
        expect(isSoftwareCompositing({ gpu_compositing: "enabled_on" })).toBe(false);
        expect(isSoftwareCompositing({})).toBe(false);
        expect(isSoftwareCompositing(null)).toBe(false);
    });

    it("is answered by the dashboard's stylesheet dropping the backdrop blur", () => {
        const css = readFileSync(new URL("../../../../dashboard/apps/web/src/app/globals.css", import.meta.url), "utf8");
        const rule = new RegExp(`:root\\[${SOFTWARE_COMPOSITING_ATTRIBUTE}\\] \\*[^{]*\\{\\s*backdrop-filter: none !important;`);
        expect(css).toMatch(rule);
    });
});
