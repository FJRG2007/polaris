/**
 * Which pictures a conversation draws from a preview rather than the original
 * (BUG-0236).
 */

import { describe, expect, it } from "vitest";
import { PREVIEW_EDGE, previewableType, previewUrl, wantsPreview } from "@/lib/chat/picture-preview";

const PHOTO = { contentType: "image/jpeg", size: 4_200_000, width: 4032, height: 3024 };

describe("wantsPreview", () => {
    it("asks for a preview of a phone photograph", () => {
        expect(wantsPreview(PHOTO)).toBe(true);
    });

    it("asks for one when nobody measured the picture", () => {
        expect(wantsPreview({ ...PHOTO, width: null, height: null })).toBe(true);
    });

    it("draws a picture already as small as its preview from itself", () => {
        expect(wantsPreview({ ...PHOTO, size: 150_000 })).toBe(false);
        expect(wantsPreview({ ...PHOTO, width: PREVIEW_EDGE, height: 600 })).toBe(false);
    });

    it("never asks for a sealed or borrowed file", () => {
        expect(wantsPreview({ ...PHOTO, sealed: true })).toBe(false);
        expect(wantsPreview({ ...PHOTO, borrowed: true })).toBe(false);
    });

    it("keeps what may move, and drawings, as they are", () => {
        expect(wantsPreview({ ...PHOTO, contentType: "image/gif" })).toBe(false);
        expect(wantsPreview({ ...PHOTO, contentType: "image/webp" })).toBe(false);
        expect(wantsPreview({ ...PHOTO, contentType: "image/svg+xml" })).toBe(false);
    });
});

describe("previewableType", () => {
    it("reads the type without its parameters, in any case", () => {
        expect(previewableType("IMAGE/PNG; charset=binary")).toBe(true);
        expect(previewableType("application/pdf")).toBe(false);
    });
});

describe("previewUrl", () => {
    it("is the attachment's own route, asked for its preview", () => {
        expect(previewUrl("a1")).toBe("/api/chat/attachments/a1?preview=1");
    });
});
