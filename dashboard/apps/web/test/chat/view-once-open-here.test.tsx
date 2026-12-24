// @vitest-environment jsdom

/**
 * Opening a view-once file in the browser: the server's refusals read as the
 * route means them, a failure after the open was spent says so instead of
 * "Opened", and the card never stays on "Opening..." whatever went wrong.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ChatAttachmentView } from "@/lib/chat/messages";

const crypto = vi.hoisted(() => ({ fails: false }));
vi.mock("@polaris/chat-crypto/file-content", () => ({
    openFile: async (_key: Uint8Array, bytes: Uint8Array) => {
        if (crypto.fails) throw new Error("digest mismatch");
        return bytes;
    }
}));

import { openOnceHere, refusalSpends } from "@/app/(app)/chat/view-once-open";

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    crypto.fails = false;
});

function answer(response: Response | (() => Promise<Response>)) {
    const fetcher = vi.fn(typeof response === "function" ? response : async () => response);
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
}

const REF = { id: "f1", key: "AAAA", sha256: "AAAA", type: "image/png" } as unknown as Parameters<typeof openOnceHere>[1];

describe("openOnceHere", () => {
    it("reads 404 and 409 as spent, and the route's 410 (the open given back) as not", async () => {
        expect(refusalSpends(404)).toBe(true);
        expect(refusalSpends(409)).toBe(true);
        expect(refusalSpends(410)).toBe(false);
        expect(refusalSpends(403)).toBe(false);

        answer(Response.json({ error: "That file is no longer stored." }, { status: 410 }));
        expect(await openOnceHere("f1")).toEqual({ error: "That file is no longer stored.", spent: false });
        answer(Response.json({ error: "You already opened this." }, { status: 409 }));
        expect(await openOnceHere("f1")).toEqual({ error: "You already opened this.", spent: true });
    });

    it("says it was spent and not shown when the bytes are cut off after the open", async () => {
        const broken = new Response("x");
        vi.spyOn(broken, "arrayBuffer").mockRejectedValue(new TypeError("network error"));
        answer(broken);
        expect(await openOnceHere("f1")).toEqual({ error: "", spent: true, lost: true });
    });

    it("says it was spent and not shown when a sealed one does not open here", async () => {
        crypto.fails = true;
        answer(new Response(new Uint8Array([1, 2, 3])));
        expect(await openOnceHere("f1", REF)).toEqual({ error: "", spent: true, lost: true });
    });

    it("opens a sealed one with what it needs loaded before the open is asked", async () => {
        const fetcher = answer(new Response("hello", { headers: { "Content-Type": "application/octet-stream" } }));
        const created = vi.fn(() => "blob:once");
        vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: created }));
        const opened = await openOnceHere("f1", REF);
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(opened).toMatchObject({ type: "image/png", url: "blob:once", text: null });
    });

    it("is not spent when the request never reached the server", async () => {
        answer(async () => {
            throw new TypeError("offline");
        });
        expect(await openOnceHere("f1")).toEqual({ error: "", spent: false });
    });
});

const { ViewOnceCard } = await import("@/app/(app)/chat/view-once-card");

const FILE = {
    id: "f1",
    name: "photo.png",
    contentType: "image/png",
    size: 10,
    viewOnce: { opened: false, gone: false, openedCount: 0, seconds: null, captured: null }
} as unknown as ChatAttachmentView & { viewOnce: NonNullable<ChatAttachmentView["viewOnce"]> };

describe("the view-once card", () => {
    it("in a browser says to open it on the phone and offers nothing to press", async () => {
        render(<ViewOnceCard file={FILE} mine={false} />, { wrapper: MessagesWrapper });
        expect(await screen.findByText("Open it on your phone, in the Polaris app.")).toBeTruthy();
        expect(screen.queryByRole("button")).toBeNull();
    });
});
