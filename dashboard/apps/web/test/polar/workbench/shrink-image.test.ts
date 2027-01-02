import { describe, expect, it } from "vitest";
import { shrinkableImage } from "@/lib/polar/shrink-image";

const accepted = ["image/jpeg", "image/png", "application/pdf"];

describe("shrinkableImage", () => {
    it("redraws a photo that is too large or in a format not taken", () => {
        expect(shrinkableImage({ type: "image/jpeg", size: 200 }, accepted, 100)).toBe(true);
        expect(shrinkableImage({ type: "image/heic", size: 50 }, accepted, 100)).toBe(true);
    });

    it("leaves what already fits, and what cannot be redrawn", () => {
        expect(shrinkableImage({ type: "image/png", size: 50 }, accepted, 100)).toBe(false);
        expect(shrinkableImage({ type: "image/gif", size: 200 }, accepted, 100)).toBe(false);
        expect(shrinkableImage({ type: "application/pdf", size: 200 }, accepted, 100)).toBe(false);
    });
});
