import { describe, expect, it } from "vitest";
import { linksIn } from "@/lib/terminal-links";

const urls = (line: string) => linksIn(line).map((link) => link.url);

describe("addresses in terminal output", () => {
    it("leaves the sentence's punctuation and its brackets out", () => {
        expect(urls("see (https://example.com/a_(b)). Then http://x.test/?q=1,")).toEqual([
            "https://example.com/a_(b)",
            "http://x.test/?q=1"
        ]);
    });

    it("says where each one sits", () => {
        expect(linksIn("at https://example.com now")).toEqual([
            { start: 3, end: 22, url: "https://example.com" }
        ]);
    });

    it("makes no link of anything else", () => {
        expect(urls("javascript:alert(1) file:///etc/passwd http://")).toEqual([]);
    });
});
