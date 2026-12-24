import { describe, expect, it } from "vitest";
import { LOGO_DOTS, LOGO_MAX_HEIGHT, ditherToRaster, grayOf, logoSize, readLogoRasters } from "@polaris-app/hospitality/src/model/logo-raster";

describe("venue logo raster", () => {
    it("fits the logo to the paper's dots, in whole bytes, and no taller than the cap", () => {
        const size = logoSize(1000, 500, "80");
        expect(size.width).toBeLessThanOrEqual(LOGO_DOTS["80"]);
        expect(size.width % 8).toBe(0);
        expect(size.height).toBeLessThanOrEqual(LOGO_MAX_HEIGHT);
        expect(size.height).toBeGreaterThan(0);
        expect(logoSize(0, 0, "58")).toEqual({ width: 8, height: 1 });
        expect(logoSize(Number.NaN, 10, "58")).toEqual({ width: 8, height: 1 });
    });

    it("prints black as dots and white as paper, leftmost dot in the high bit", () => {
        expect(ditherToRaster(new Uint8Array(8).fill(0), 8, 1)).toEqual({ width: 8, height: 1, bits: "/w==" });
        expect(ditherToRaster(new Uint8Array(8).fill(255), 8, 1).bits).toBe("AA==");
        const left = new Uint8Array(8).fill(255);
        left[0] = 0;
        expect(ditherToRaster(left, 8, 1).bits).toBe("gA==");
    });

    it("reads a transparent pixel as paper", () => {
        expect(Array.from(grayOf(new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 255]), 2, 1))).toEqual([255, 0]);
    });

    it("keeps only rasters whose bytes match their size and that fit their paper", () => {
        const dot = { width: 8, height: 1, bits: "/w==" };
        const good = { "58": dot, "76": dot, "80": dot };
        expect(readLogoRasters(good)).toEqual(good);
        expect(readLogoRasters({ ...good, "58": { width: 8, height: 2, bits: "/w==" } })).toBeNull();
        expect(readLogoRasters({ ...good, "58": { width: 392, height: 1, bits: Buffer.alloc(49).toString("base64") } })).toBeNull();
        expect(readLogoRasters({ "58": dot })).toBeNull();
        expect(readLogoRasters("nope")).toBeNull();
    });
});
