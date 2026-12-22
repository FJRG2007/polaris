/**
 * Code boxes for codes that are not all digits: what is kept of what is typed
 * or pasted.
 */

import { describe, expect, it } from "vitest";
import {
    codeClean,
    codeDigits,
    pasteInto
} from "../../../../packages/ui/src/components/code-boxes";

describe("code alphabets", () => {
    it("keeps digits only unless told otherwise", () => {
        expect(codeDigits("3d-288c")).toBe("3288");
    });

    it("keeps a TV's hex code in capitals", () => {
        expect(codeDigits("3d 288c", 6, "hex")).toBe("3D288C");
        expect(codeClean("xyz", "hex")).toBe("");
    });

    it("drops the dashes of a pasted grouped code", () => {
        expect(pasteInto("", 0, 0, "abcd-2345", 8, "alphanumeric")).toEqual({
            value: "ABCD2345",
            caret: 8
        });
    });
});
