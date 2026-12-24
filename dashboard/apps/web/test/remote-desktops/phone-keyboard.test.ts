/**
 * Pins how text from a phone's on-screen keyboard is worked out from the
 * hidden field: added characters are typed, removed ones are backspaces.
 */
import { describe, expect, it } from "vitest";
import { SENTINEL, diffTyped } from "@polaris-app/remote-desktops/src/screens/phone-keyboard";

describe("phone keyboard", () => {
    it("types what was added after the sentinel", () => {
        expect(diffTyped(SENTINEL, `${SENTINEL}a`)).toEqual({ backspaces: 0, text: "a" });
        expect(diffTyped(SENTINEL, `${SENTINEL}hello world`)).toEqual({ backspaces: 0, text: "hello world" });
    });

    it("sends a backspace for each character removed", () => {
        expect(diffTyped(SENTINEL, SENTINEL.slice(1))).toEqual({ backspaces: 1, text: "" });
        expect(diffTyped(SENTINEL, "")).toEqual({ backspaces: SENTINEL.length, text: "" });
    });

    it("replaces a word autocorrect rewrote", () => {
        expect(diffTyped(`${SENTINEL}teh`, `${SENTINEL}the `)).toEqual({ backspaces: 2, text: "he " });
    });

    it("counts an emoji as one character", () => {
        const emoji = String.fromCodePoint(0x1f600);
        expect(diffTyped(`${SENTINEL}${emoji}`, SENTINEL)).toEqual({ backspaces: 1, text: "" });
        expect(diffTyped(SENTINEL, `${SENTINEL}${emoji}`)).toEqual({ backspaces: 0, text: emoji });
    });

    it("sends nothing when nothing changed", () => {
        expect(diffTyped(SENTINEL, SENTINEL)).toEqual({ backspaces: 0, text: "" });
    });
});
