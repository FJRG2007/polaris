import { unfenced } from "../../src/features/writing";
import { transitions } from "../../src/features/status";
import { describe, expect, it } from "vitest";

const session = (state: string, id = "s") => ({ id, state, title: "T" }) as never;

describe("session notices", () => {
    it("learns quietly, then says each change once until it works again", () => {
        const seen = new Map<string, string>();
        const said = new Set<string>();
        const look = (state: string, first = false) => transitions(seen, said, [session(state)], first).map((notice) => notice.kind);
        expect(look("waiting", true)).toEqual([]);
        expect(look("waiting")).toEqual([]);
        expect(look("working")).toEqual([]);
        expect(look("waiting")).toEqual(["needsYou"]);
        expect(look("waiting")).toEqual([]);
        expect(look("working")).toEqual([]);
        expect(look("stopped")).toEqual(["done"]);
        expect(transitions(seen, said, [session("stopped", "old")], false)).toEqual([]);
    });
});

describe("an answer used as text", () => {
    it("loses the fence around it and nothing else", () => {
        expect(unfenced("```ts\nconst a = 1;\n```")).toBe("const a = 1;");
        expect(unfenced("  return a;")).toBe("  return a;");
    });
});
