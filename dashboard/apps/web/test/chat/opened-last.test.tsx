// @vitest-environment jsdom

/**
 * A conversation's last line in the list (phone and desktop alike) when it is
 * a sealed message: blank only until this device has tried it. Opened with
 * only files, it reads as an attachment; tried and not opened, it says so.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";

const sealed = vi.hoisted(() => ({
    opened: new Map<string, { body: string; files?: unknown[] } | null>(),
    answer: "opens" as "opens" | "throws"
}));

vi.mock("@/lib/chat/e2ee/sealed-chat", () => ({
    sealedChatActive: () => true,
    onSealedChatActive: () => () => undefined,
    onKeysArrived: () => () => undefined,
    sealedViewerId: () => null,
    openedContent: (id: string) => sealed.opened.get(id),
    openSealed: async () => {
        if (sealed.answer === "throws") throw new Error("the device would not start");
        return new Map();
    }
}));
vi.mock("@/lib/chat/e2ee/sealed-files", () => ({}));
vi.mock("@/app/(app)/chat/sealed-stills", () => ({}));
vi.mock("@/app/(app)/chat/sealed-reactions", () => ({}));

const { useOpenedLast } = await import("@/app/(app)/chat/opened-sealed");

afterEach(() => {
    cleanup();
    sealed.opened.clear();
    sealed.answer = "opens";
});

const LAST = { body: "", sealedId: "m1", authorId: "a", kind: "text" };

describe("useOpenedLast", () => {
    it("marks an opened line of only files as opened, with no words", () => {
        sealed.opened.set("m1", { body: "", files: [{ id: "f1" }] });
        const { result } = renderHook(() => useOpenedLast("c1", LAST));
        expect(result.current).toMatchObject({ body: "", sealedOpen: "opened" });
    });

    it("marks a line that was tried and did not open as failed", () => {
        sealed.opened.set("m1", null);
        const { result } = renderHook(() => useOpenedLast("c1", LAST));
        expect(result.current?.sealedOpen).toBe("failed");
    });

    it("marks a line whose opening threw here as failed", async () => {
        sealed.answer = "throws";
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const { result } = renderHook(() => useOpenedLast("c1", LAST));
        expect(result.current?.sealedOpen).toBeUndefined();
        await waitFor(() => expect(result.current?.sealedOpen).toBe("failed"));
        warn.mockRestore();
    });

    it("leaves a line not sealed alone", () => {
        const plain = { body: "hello", authorId: "a", kind: "text" };
        const { result } = renderHook(() => useOpenedLast("c1", plain));
        expect(result.current).toBe(plain);
    });
});
