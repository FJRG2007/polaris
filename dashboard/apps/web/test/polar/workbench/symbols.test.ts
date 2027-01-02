import { describe, expect, it } from "vitest";
import { definesWord, jumped, stepped } from "@/lib/polar/workbench/symbols";
import { declaredName, symbolPattern } from "@/lib/polar/workbench/symbols";

describe("where a name is introduced", () => {
    it("knows a definition from a use", () => {
        for (const line of [
            "export function load(id) {",
            "const load = async () => 1;",
            "class load extends Base {",
            "    async load(id: string): Promise<void> {",
            "def load(self):",
            "func (s *Store) load() error {"
        ])
            expect(definesWord(line, "load")).toBe(true);
        for (const line of ["await load(id);", "import { load } from x", "const loader = 1;"])
            expect(definesWord(line, "load")).toBe(false);
    });

    it("walks back and on again", () => {
        const a = { path: "a.ts", line: 1 };
        const b = { path: "b.ts", line: 2 };
        const went = jumped({ back: [], forward: [] }, a);
        const back = stepped(went, b, "back");
        expect(back?.place).toEqual(a);
        expect(stepped(back!.trail, a, "forward")?.place).toEqual(b);
        expect(stepped(went, b, "forward")).toBeNull();
    });
});

describe("looking for a symbol by part of its name", () => {
    it("reads only part of a name as a search", () => {
        expect(symbolPattern("Row")).toContain("[A-Za-z0-9_$]*Row");
        for (const query of ["a", "a b", "x(", ".*"]) expect(symbolPattern(query)).toBeNull();
    });

    it("names what the line declares", () => {
        expect(declaredName("export function parseRow(line) {", "row")).toBe("parseRow");
        expect(declaredName("const other = parseRow(line);", "row")).toBeNull();
    });
});
