import { describe, expect, it } from "vitest";
import * as reader from "../../src/document-reader/index.js";

const status = (id: string) => reader.checkTaxId(id).status;

describe("Spanish tax ids", () => {
    it("checks a NIF's letter", () => {
        expect(status("12345678Z")).toBe("valid");
        expect(status("12345678A")).toBe("invalid");
        expect(status("54362315-K")).toBe("valid");
    });

    it("checks a NIE's letter", () => {
        expect(status("X-2482300W")).toBe("valid");
        expect(status("X2482300A")).toBe("invalid");
        expect(reader.checkTaxId("x2482300w").kind).toBe("nie");
    });

    it("checks a CIF's control by organization type", () => {
        expect(status("B12345674")).toBe("valid");
        expect(status("B12345675")).toBe("invalid");
        expect(status("A58818501")).toBe("valid");
        // A foundation-style organization letter takes a letter control.
        expect(status("J99216582")).toBe("valid");
        expect(status("Q2826000H")).toBe("valid");
        expect(status("Q28260008")).toBe("invalid");
    });

    it("reads the ES prefix and printed separators", () => {
        expect(reader.checkTaxId("ES B-1234567.4")).toMatchObject({ normalized: "ESB12345674", country: "ES", kind: "cif", status: "valid" });
    });
});

describe("EU VAT numbers", () => {
    it.each([
        ["PT501964843", "valid"],
        ["PT501964842", "invalid"],
        ["DE136695976", "valid"],
        ["DE136695977", "invalid"],
        ["FR40303265045", "valid"],
        ["FR41303265045", "invalid"],
        ["IT00743110157", "valid"],
        ["IT00743110158", "invalid"],
        ["NL004495445B01", "valid"],
        ["NL004495446B01", "invalid"],
        ["BE0403019261", "valid"],
        ["BE0403019262", "invalid"],
        ["PL8567346215", "valid"],
        ["PL8567346216", "invalid"]
    ])("%s is %s", (id, expected) => {
        expect(status(id)).toBe(expected);
    });

    it("says when only the format was checked", () => {
        expect(status("ATU12345678")).toBe("format-only");
        expect(status("ATX12345678")).toBe("invalid");
        expect(status("FRXX303265045")).toBe("format-only");
    });

    it("does not take a stray word for an id", () => {
        expect(status("TOTAL")).toBe("invalid");
    });
});
