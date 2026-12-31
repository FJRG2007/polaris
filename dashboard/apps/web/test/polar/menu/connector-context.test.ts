import { describe, expect, it, vi } from "vitest";
import * as context from "@/lib/polar/connectors/context";

describe("paging a server's lists", () => {
    it("follows cursors up to the page budget", async () => {
        const page = vi.fn(async (cursor?: string) => ({
            prompts: [{ name: `p${cursor ?? 0}` }],
            nextCursor: String(Number(cursor ?? 0) + 1)
        }));
        const found = await context.readPages(page, "prompts");
        expect(page).toHaveBeenCalledTimes(context.CONTEXT_PAGES);
        expect(found).toHaveLength(context.CONTEXT_PAGES);
    });

    it("stops on a repeated cursor, and on an answer that is no list", async () => {
        const loop = vi.fn(async () => ({ prompts: [{ name: "a" }], nextCursor: "same" }));
        await context.readPages(loop, "prompts");
        expect(loop).toHaveBeenCalledTimes(2);
        for (const bad of [null, "text", { prompts: "no" }]) {
            expect(await context.readPages(async () => bad, "prompts")).toEqual([]);
        }
    });

    it("keeps no more than the entry budget", async () => {
        const huge = Array.from({ length: 5000 }, (_, i) => ({ name: `p${i}` }));
        const found = await context.readPages(async () => ({ prompts: huge }), "prompts");
        expect(found).toHaveLength(context.CONTEXT_ITEMS);
    });
});

describe("a malformed server", () => {
    it("leaves out only the bad entries and caps what it keeps", () => {
        const prompts = context.toPrompts([
            null,
            { title: "no name" },
            { name: "ok", description: "x".repeat(5000), arguments: [1, { name: "who" }] }
        ]);
        expect(prompts).toHaveLength(1);
        expect(prompts[0]!.description).toHaveLength(300);
        expect(prompts[0]!.args).toEqual([{ name: "who", description: "", required: false }]);
        expect(context.toResources([{ uri: 4 }, { uri: "a://b" }], [{}])).toEqual([
            { uri: "a://b", name: "a://b", description: "", variables: [] }
        ]);
    });

    it("cuts content with a note, and names what is not text", () => {
        const text = context.resourceText({ contents: [{ text: "y".repeat(50) }] }, 10);
        expect(text).toBe("yyyyyyyyyy\n[cut: 40 more characters not included]");
        expect(context.resourceText({ contents: [{ blob: "AAAA", mimeType: "image/png" }] })).toBe(
            "[image/png content, not readable as text]"
        );
        expect(context.resourceText({})).toBe("");
        expect(
            context.promptText({
                messages: [{ role: "user", content: { type: "text", text: "hi" } }, 7]
            })
        ).toBe("user: hi");
    });

    it("fills a template's placeholders without letting a value leave its place", () => {
        expect(context.templateVariables("db://{table}/rows{?limit}")).toEqual(["table", "limit"]);
        expect(context.expandTemplate("db://{table}{?limit}", { table: "a/b", limit: "5" })).toBe(
            "db://a%2Fb?limit=5"
        );
    });
});
