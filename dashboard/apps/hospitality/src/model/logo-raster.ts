/**
 * A venue's logo in printer dots: one black-or-white bit per dot, made once
 * when the logo is chosen and kept with the venue, so printing a receipt never
 * decodes a picture.
 *
 * The picture is drawn where it is chosen (the browser has the decoder); this
 * module is what turns its gray levels into dots and checks a raster that
 * arrives, so the server never stores one the printer would refuse.
 *
 * Pure module: no imports from the server or the browser.
 */

import { z } from "zod";
import { ticketRasterSchema, type TicketRaster } from "./print-contract";

/** Paper widths a raster is made for, and the dots a line holds on each (the printer layer's own numbers). */
export const LOGO_PAPERS = ["58", "76", "80"] as const;
export type LogoPaper = (typeof LOGO_PAPERS)[number];
export const LOGO_DOTS: Readonly<Record<LogoPaper, number>> = { "58": 384, "76": 400, "80": 576 };

/** Tallest a logo prints, in dots (about 2 cm at 203 dpi): a logo, not a poster. */
export const LOGO_MAX_HEIGHT = 160;

/** The size a picture prints at on a paper: as large as fits, the width a whole number of bytes. */
export function logoSize(sourceWidth: number, sourceHeight: number, paper: LogoPaper): { width: number; height: number } {
    const maxWidth = LOGO_DOTS[paper];
    if (!(sourceWidth > 0) || !(sourceHeight > 0)) return { width: 8, height: 1 };
    const scale = Math.min(maxWidth / sourceWidth, LOGO_MAX_HEIGHT / sourceHeight);
    const width = Math.min(maxWidth, Math.max(8, Math.floor((sourceWidth * scale) / 8) * 8));
    const height = Math.min(LOGO_MAX_HEIGHT, Math.max(1, Math.round((sourceHeight * width) / sourceWidth)));
    return { width, height };
}

/**
 * Gray levels from RGBA pixels, laid over white paper: a transparent pixel is
 * white, not black, so a logo with no background prints as itself.
 */
export function grayOf(rgba: ArrayLike<number>, width: number, height: number): Float32Array {
    const gray = new Float32Array(width * height);
    for (let i = 0; i < gray.length; i++) {
        const alpha = (rgba[i * 4 + 3] ?? 255) / 255;
        const luma = 0.299 * (rgba[i * 4] ?? 255) + 0.587 * (rgba[i * 4 + 1] ?? 255) + 0.114 * (rgba[i * 4 + 2] ?? 255);
        gray[i] = luma * alpha + 255 * (1 - alpha);
    }
    return gray;
}

/**
 * Floyd-Steinberg dithering into packed bits, base64: a dot is set (black)
 * where the gray is dark, the error spread to the neighbors so shades keep
 * their tone. Rows top to bottom, the high bit of each byte leftmost.
 */
export function ditherToRaster(gray: ArrayLike<number>, width: number, height: number): TicketRaster {
    const levels = Float32Array.from({ length: width * height }, (_, i) => gray[i] ?? 255);
    const rowBytes = width / 8;
    const bytes = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            const old = levels[i] ?? 255;
            const black = old < 128;
            const error = old - (black ? 0 : 255);
            if (black) bytes[y * rowBytes + (x >> 3)]! |= 0x80 >> (x & 7);
            if (x + 1 < width) levels[i + 1]! += (error * 7) / 16;
            if (y + 1 < height) {
                if (x > 0) levels[i + width - 1]! += (error * 3) / 16;
                levels[i + width]! += (error * 5) / 16;
                if (x + 1 < width) levels[i + width + 1]! += error / 16;
            }
        }
    }
    return { width, height, bits: toBase64(bytes) };
}

function toBase64(bytes: Uint8Array): string {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

/** How many bytes a base64 string decodes to, without decoding it. */
function decodedLength(bits: string): number | null {
    if (bits.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(bits)) return null;
    return (bits.length / 4) * 3 - (bits.endsWith("==") ? 2 : bits.endsWith("=") ? 1 : 0);
}

/** A raster that fits its paper and holds exactly the dots its size says. */
function rasterFor(paper: LogoPaper) {
    return ticketRasterSchema.refine(
        (raster) => raster.width <= LOGO_DOTS[paper] && raster.height <= LOGO_MAX_HEIGHT && decodedLength(raster.bits) === (raster.width / 8) * raster.height
    );
}

/** A venue's logo rasters, one per paper width, as the venue keeps them. */
export const logoRastersSchema = z.object({ "58": rasterFor("58"), "76": rasterFor("76"), "80": rasterFor("80") });
export type LogoRasters = z.infer<typeof logoRastersSchema>;

/** The stored rasters, or null when there are none or they no longer read (read total: a bad row prints no logo). */
export function readLogoRasters(value: unknown): LogoRasters | null {
    const parsed = logoRastersSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}
