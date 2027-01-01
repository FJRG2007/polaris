import { describe, expect, it } from "vitest";
import * as prefs from "@/lib/terminal-prefs";

const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

describe("terminal preferences", () => {
    it("keeps programs away from the clipboard until asked", () => {
        expect(prefs.DEFAULT_TERMINAL_PREFS.programCopy).toBe(false);
        expect(prefs.parseTerminalPrefs("nonsense").programCopy).toBe(false);
        expect(prefs.parseTerminalPrefs('{"programCopy":"yes","cursor":"bar"}')).toMatchObject({
            programCopy: false,
            cursor: "bar"
        });
    });

    it("reads a write and never a read from OSC 52", () => {
        expect(prefs.osc52Text(`c;${base64("año")}`)).toBe("año");
        expect(prefs.osc52Text("c;?")).toBeNull();
        expect(prefs.osc52Text("c;not base64!")).toBeNull();
        expect(prefs.osc52Text(`c;${base64("x".repeat(prefs.PROGRAM_COPY_MAX + 1))}`)).toBeNull();
    });

    it("trims shared indentation and line ends", () => {
        expect(prefs.trimSelection("    one   \n      two\n\n    three")).toBe(
            "one\n  two\n\nthree"
        );
    });

    it("shows a program title on one bounded line", () => {
        expect(prefs.programTitle("a\u0007b\u202ec\n")).toBe("abc");
        expect(prefs.programTitle("x".repeat(200))).toHaveLength(80);
    });
});
