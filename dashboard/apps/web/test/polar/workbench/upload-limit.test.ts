import { describe, expect, it } from "vitest";
import { refusalOf, uploadLimit } from "@/components/polar/polar-uploads";

const pdf = (size: number) => ({ type: "application/pdf", size });

describe("how large an attached file may be", () => {
    it("takes a larger file for a coding agent than for a model", () => {
        const size = 20 * 1024 * 1024;
        expect(refusalOf(pdf(size))).toBe("too_large");
        expect(refusalOf(pdf(size), "session")).toBeNull();
        expect(refusalOf(pdf(uploadLimit("session") + 1), "session")).toBe("too_large");
    });

    it("refuses a kind it does not take, whoever reads it", () => {
        expect(refusalOf({ type: "application/zip", size: 1 }, "session")).toBe("unsupported_type");
    });
});
