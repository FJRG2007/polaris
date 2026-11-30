/**
 * The sharer's own preview is drawn from a lighter clone of the capture
 * (BUG-0161).
 */

import { describe, expect, it } from "vitest";
import { PREVIEW_EDGE, PREVIEW_FPS, previewConstraints } from "@/app/(app)/chat/screen-preview";

describe("the sharer's own preview", () => {
    it("is held to a few frames a second and a bounded size, on both edges", () => {
        expect(previewConstraints()).toEqual({
            frameRate: { max: PREVIEW_FPS },
            width: { max: PREVIEW_EDGE },
            height: { max: PREVIEW_EDGE }
        });
        expect(PREVIEW_FPS).toBeLessThanOrEqual(15);
    });
});
