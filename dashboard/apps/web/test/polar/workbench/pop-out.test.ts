import { describe, expect, it } from "vitest";
import { popOutLayout } from "@/lib/polar/workbench/pop-out";

describe("the address of a tab in a window of its own", () => {
    it("shows that one tab", () => {
        const layout = popOutLayout({ pop: '{"kind":"session","sessionId":"s1"}' });
        const tabs = layout?.groups.flatMap((group) => group.tabs) ?? [];
        expect(tabs.map((tab) => tab.target)).toEqual([{ kind: "session", sessionId: "s1" }]);
    });

    it("refuses anything that is not a tab's target", () => {
        for (const pop of ["", "{", '{"kind":"nothing"}', '{"kind":"new","mode":"chat"}'])
            expect(popOutLayout({ pop })).toBeNull();
        expect(popOutLayout({})).toBeNull();
    });
});
