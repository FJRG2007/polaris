// @vitest-environment jsdom
/**
 * A private screen is still a visit: the tracker counts it and keeps only its title
 * to itself. A file of its own, because a loaded tracker stays wrapped around
 * `history` for as long as the document lives.
 */

import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";

const SOURCE = await readFile(join(process.cwd(), "public", "analytics.js"), "utf8");

describe("private screens", () => {
    it("counts each chat view, in-app navigation included, without its title", async () => {
        const beats: { type: string; url: string; title?: string }[] = [];
        vi.stubGlobal("requestIdleCallback", (run: () => void) => run());
        vi.stubGlobal(
            "fetch",
            vi.fn(async (_url: string, init?: { body?: string }) => {
                if (init?.body) beats.push(JSON.parse(init.body));
                return new Response(null, { status: 204 });
            })
        );
        window.history.replaceState(null, "", "/chat");
        document.title = "A private conversation";
        const tag = document.createElement("script");
        tag.src = "https://polaris.example/analytics.js";
        tag.setAttribute("data-key", "abcdefgh12");
        tag.setAttribute("data-private-paths", "/chat");
        Object.defineProperty(document, "currentScript", { value: tag, configurable: true });
        new Function(SOURCE)();

        const conversation = "/chat/c/0190b5b4-1c2d-7e3f-8a9b-0c1d2e3f4a5b";
        window.history.pushState(null, "", conversation);
        await new Promise((resolve) => setTimeout(resolve, 10));

        const views = beats.filter((beat) => beat.type === "view");
        expect(views.map((beat) => beat.url)).toEqual(["/chat", conversation]);
        expect(views.every((beat) => beat.title === undefined)).toBe(true);
    });
});
