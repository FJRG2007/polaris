/**
 * The color a profile banner takes from the face above it.
 *
 * The part worth testing is the part that decides which color a picture is
 * "of", and it has two failure modes that both look like a bug on screen: a
 * photograph is mostly muddy midtones, so a plain count of pixels hands the
 * answer to whichever gray there is the most of and every banner comes out
 * beige; and hue is a circle, so averaging it arithmetically turns red - which
 * sits at both ends - into cyan, the color opposite the one in the picture.
 *
 * The band it draws is also held inside a range on purpose. A photograph of a
 * neon sign must not put a fully saturated stripe behind somebody's face, and a
 * washed-out one must not put up a rectangle that reads as a failed image.
 */

import { describe, expect, it } from "vitest";
import { accentGradient, cssColor, dominantColor } from "@/lib/profile-accent";

/** A picture, as the canvas hands one over: four bytes per pixel. */
function pixels(colours: [number, number, number, number][]): Uint8ClampedArray {
    return new Uint8ClampedArray(colours.flat());
}

/** `count` pixels of one color, fully opaque. */
function block(count: number, red: number, green: number, blue: number) {
    return Array.from({ length: count }, () => [red, green, blue, 255] as [number, number, number, number]);
}

describe("the color a picture is of", () => {
    it("finds the one color in a picture of one color", () => {
        const accent = dominantColor(pixels(block(16, 30, 90, 200)));
        expect(Math.round(accent!.hue)).toBeGreaterThan(200);
        expect(Math.round(accent!.hue)).toBeLessThan(230);
    });

    it("ignores the grays a photograph is mostly made of", () => {
        // Nine parts gray to one part orange: the gray is what there is most of
        // and the orange is what the picture is of.
        const accent = dominantColor(pixels([...block(90, 128, 128, 130), ...block(10, 230, 120, 20)]));
        expect(Math.round(accent!.hue)).toBeGreaterThan(15);
        expect(Math.round(accent!.hue)).toBeLessThan(45);
    });

    it("averages hue around the circle rather than through the middle of it", () => {
        // Half just clockwise of red, half just anticlockwise. The mean is red,
        // not the cyan an arithmetic average of 5 and 355 would give.
        const accent = dominantColor(pixels([...block(8, 200, 20, 30), ...block(8, 200, 30, 20)]));
        const hue = accent!.hue;
        expect(hue > 340 || hue < 20).toBe(true);
    });

    it("has no answer for a picture with no color in it", () => {
        expect(dominantColor(pixels(block(16, 20, 20, 20)))).toBeNull();
        expect(dominantColor(pixels(block(16, 250, 250, 250)))).toBeNull();
        expect(dominantColor(new Uint8ClampedArray([0, 0, 0, 0]))).toBeNull();
    });

    it("keeps the band inside what a background can be", () => {
        const shouting = dominantColor(pixels(block(16, 255, 0, 0)))!;
        expect(shouting.saturation).toBeLessThanOrEqual(70);
        expect(shouting.lightness).toBeGreaterThanOrEqual(32);
        expect(shouting.lightness).toBeLessThanOrEqual(52);

        const washed = dominantColor(pixels(block(16, 185, 150, 150)))!;
        expect(washed.saturation).toBeGreaterThanOrEqual(30);
    });
});

describe("the band", () => {
    it("is the color and a shade of itself, not a flat rectangle", () => {
        const accent = { hue: 200, saturation: 50, lightness: 44 };
        const gradient = accentGradient(accent);
        expect(gradient).toContain(cssColor(accent));
        expect(gradient.startsWith("linear-gradient(")).toBe(true);
        // The far end is a different color, or there was no point drawing one.
        expect(gradient).not.toBe(`linear-gradient(135deg, ${cssColor(accent)} 0%, ${cssColor(accent)} 100%)`);
    });

    it("stays inside the lightness a color can have, however dark the start", () => {
        // The far end is darker than the near one, and a dark enough color would
        // otherwise be asked for at a negative lightness - which is not a color,
        // and paints as nothing at all.
        const gradient = accentGradient({ hue: 10, saturation: 40, lightness: 10 });
        const lightnesses = [...gradient.matchAll(/hsl\(\d+ \d+% (\d+)%\)/g)].map((match) =>
            Number(match[1])
        );
        expect(lightnesses).toHaveLength(2);
        for (const lightness of lightnesses) expect(lightness).toBeGreaterThan(0);
    });
});
