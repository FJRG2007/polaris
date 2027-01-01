/** What counts as an AI crawler reading a page, and how the edge's log is told apart. */

import { describe, expect, it, vi } from "vitest";
import { crawlerFace, crawlerKind, crawlerOf } from "@polaris/core";

vi.mock("@polaris/db", () => ({ prisma: {}, Prisma: {} }));
const { crawlerHit } = await import("@/lib/analytics-crawlers");

const GPT = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)";
const read = (path: string, status = 200, userAgent: string | null = GPT, method = "GET") =>
    crawlerHit("site", 5, { method, path, status, userAgent });

describe("an AI crawler", () => {
    it("is named, with who runs it", () => {
        expect(crawlerOf(GPT)).toEqual({ name: "gptbot", kind: "training" });
        expect(crawlerKind("Mozilla/5.0 (compatible; Claude-User/1.0)")).toBe("assistant");
        expect(crawlerOf("Mozilla/5.0 (Windows NT 10.0) Chrome/140.0")).toBeNull();
        expect(crawlerFace("claudebot")).toEqual({ label: "ClaudeBot", owner: "Anthropic" });
        expect(crawlerFace("constructor")).toEqual({ label: "constructor", owner: null });
    });

    it("is counted by the page, without its query", () => {
        expect(read("/docs/start?ref=x")).toEqual({ siteId: "site", at: 5, agent: "gptbot", kind: "training", path: "/docs/start", turnedAway: false });
    });

    it("is counted for the files written for crawlers, and not for a page's own files", () => {
        for (const path of ["/robots.txt", "/llms.txt", "/sitemap.xml", "/sitemap-2.xml"]) expect(read(path)?.path).toBe(path);
        for (const path of ["/logo.png", "/app.js", "/_next/static/a", "/api/x", "/notes.txt"]) expect(read(path)).toBeNull();
    });

    it("was turned away, or read nothing", () => {
        for (const status of [401, 403, 429]) expect(read("/", status)?.turnedAway).toBe(true);
        for (const status of [301, 304, 404, 500]) expect(read("/", status)).toBeNull();
        expect(read("/", 200, GPT, "POST")).toBeNull();
        expect(read("/", 200, "Mozilla/5.0 Safari/605")).toBeNull();
        expect(read("/", 200, null)).toBeNull();
    });
});
