import { describe, expect, it } from "vitest";
import { approvalSiteOf, failureOf, siteBatchOf } from "@/lib/polar/approval-site";

const waiting = (id: string, url: string) => ({
    type: "tool-read_page",
    state: "approval-requested",
    input: { url },
    approval: { id }
});

describe("approval cards", () => {
    it("names the site of a page read as well as of a browser call", () => {
        expect(approvalSiteOf("read_page", { url: "https://docs.example.com/a" })).toBe(
            "docs.example.com"
        );
        expect(approvalSiteOf("browser", { action: "read", site: "x.com" })).toBe("x.com");
        expect(approvalSiteOf("tasks_create", { name: "a" })).toBe("");
    });

    it("says why an approved call failed instead of only 'Approved'", () => {
        expect(
            failureOf({
                state: "output-available",
                output: { ok: false, text: "Name the parent session." }
            })
        ).toBe("Name the parent session.");
        expect(failureOf({ state: "output-error", errorText: "boom" })).toBe("boom");
        expect(
            failureOf({ state: "output-available", output: { ok: true, text: "Done." } })
        ).toBeUndefined();
        expect(failureOf({ state: "approval-requested" })).toBeUndefined();
    });

    it("asks once for several page reads waiting at once", () => {
        const parts = [
            { type: "text" },
            waiting("a1", "https://one.example/"),
            waiting("a2", "https://two.example/x"),
            waiting("a3", "https://one.example/y"),
            {
                type: "tool-read_page",
                state: "output-available",
                input: { url: "https://done.example/" }
            }
        ];
        expect(siteBatchOf(parts)).toEqual({
            first: 1,
            indexes: [1, 2, 3],
            approvals: ["a1", "a2", "a3"],
            sites: ["one.example", "two.example"]
        });
        expect(siteBatchOf([waiting("a1", "https://one.example/")])).toBeNull();
    });
});
