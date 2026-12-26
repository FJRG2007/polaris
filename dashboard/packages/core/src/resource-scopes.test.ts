import { describe, expect, it } from "vitest";
import { mergeScopes } from "./resource-scopes";

const row = (id: string, ...features: string[]) => JSON.stringify([{ id, features }]);

describe("mergeScopes", () => {
    it("is no limit without rows, and nothing for an empty or rotten one", () => {
        expect(mergeScopes("analytics", [])).toBeNull();
        expect(mergeScopes("analytics", ["[]"])?.size).toBe(0);
        expect(mergeScopes("analytics", ["not json"])?.size).toBe(0);
    });

    it("adds several limits up, keeping view and dropping unknown features", () => {
        const merged = mergeScopes("analytics", [
            row("a", "edit", "root"),
            row("a", "export"),
            row("b")
        ]);
        expect([...merged!.get("a")!].sort()).toEqual(["edit", "export", "view"]);
        expect([...merged!.get("b")!]).toEqual(["view"]);
    });

    it("gives whoever may share a resource everything sharing hands out", () => {
        expect([...mergeScopes("analytics", [row("a", "manage")])!.get("a")!]).toEqual([
            "view",
            "export",
            "edit",
            "manage"
        ]);
    });
});
