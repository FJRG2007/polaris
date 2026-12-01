/**
 * Chat has a loading boundary of its own, so a move between its screens commits
 * at once instead of leaving the old screen up until the server answers: the
 * phone's back arrow from a conversation to the list did nothing for as long as
 * the round trip took (BUG-0207).
 */

import { join } from "node:path";
import { existsSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const at = vi.hoisted(() => ({ pathname: "/chat" }));
vi.mock("next/navigation", () => ({ usePathname: () => at.pathname }));

const { default: ChatLoading } = await import("@/app/(app)/chat/loading");

describe("Chat's loading boundary", () => {
    it("exists beside the layout, above every Chat page", () => {
        expect(existsSync(join(process.cwd(), "src/app/(app)/chat/loading.tsx"))).toBe(true);
    });

    it("sketches a conversation while one is opening", () => {
        at.pathname = "/chat/c/01a007f8-ad1e-7ea3-9f02-26b59be6342b";
        const opening = renderToStaticMarkup(<ChatLoading />);
        at.pathname = "/chat";
        const list = renderToStaticMarkup(<ChatLoading />);
        expect(opening.length).toBeGreaterThan(list.length);
        expect(list).toContain('aria-busy="true"');
    });
});
