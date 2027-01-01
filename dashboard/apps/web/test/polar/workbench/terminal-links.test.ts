import { describe, expect, it } from "vitest";
import { fileRefsIn, linksIn, localAddress } from "@/lib/terminal-links";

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

describe("what a session's output points at", () => {
    it("reads a server on the session's own machine, with its port and path", () => {
        expect(localAddress("http://localhost:5173/a/b?c=1")).toEqual({
            port: 5173,
            path: "a/b?c=1"
        });
        expect(localAddress("http://127.0.0.1/")).toEqual({ port: 80, path: "" });
        expect(localAddress("http://localhost.example.com:3000/")).toBeNull();
    });

    it("finds a file and its line, inside the checkout only", () => {
        const refs = (line: string) => fileRefsIn(line).map((ref) => `${ref.path}#${ref.line}`);
        expect(refs("at src/a.ts:12:5 and /session/repos/o__n/lib/b.py:3.")).toEqual([
            "src/a.ts#12",
            "lib/b.py#3"
        ]);
        expect(
            refs("http://x.test/a.js:1 example.com:80 127.0.0.1:3000 /etc/a.conf:2 ../b.ts:4")
        ).toEqual([]);
    });
});
