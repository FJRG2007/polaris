/** A new line inside a list, in the message box. `|` is the caret. */

import { describe, expect, it } from "vitest";
import { listBreak } from "@/lib/polar/list-break";

function after(shown: string): string | null {
    const caret = shown.indexOf("|");
    const text = shown.replace("|", "");
    const done = listBreak(text, caret);
    if (!done) return null;
    return "insert" in done
        ? `${text.slice(0, caret)}${done.insert}|${text.slice(caret)}`
        : `${text.slice(0, done.removeFrom)}|${text.slice(caret)}`;
}

describe("a new line in a list", () => {
    it("starts the next item, counting on and keeping its indent", () => {
        expect(after("- milk|")).toBe("- milk\n- |");
        expect(after("buy\n  * milk| now")).toBe("buy\n  * milk\n  * | now");
        expect(after("9. nine|")).toBe("9. nine\n10. |");
        expect(after("> 1) quoted|")).toBe("> 1) quoted\n> 2) |");
        expect(after("- [x] done|")).toBe("- [x] done\n- [ ] |");
    });

    it("ends the list on an item with nothing in it", () => {
        expect(after("- milk\n- |")).toBe("- milk\n|");
        expect(after("  2. |\nafter")).toBe("  |\nafter");
    });

    it("leaves everything else a plain new line", () => {
        for (const shown of ["hello|", "-|", "|- milk", "-5 degrees|", "3.5 meters|", "```\n- code|"])
            expect(after(shown), shown).toBeNull();
        expect(after("```\ncode\n```\n- item|")).toBe("```\ncode\n```\n- item\n- |");
    });
});
