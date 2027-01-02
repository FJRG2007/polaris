// @vitest-environment jsdom

/**
 * Sealed chat's product surfaces, second round, on the reading side: which
 * sealed files open by themselves and that one let go for room is not fetched
 * back in a loop (item 5), a photo sealed with no type (9), no dictation where
 * apps are off (8), the list's last lines asked together (14) and tried again
 * after a failure or when keys arrive (11).
 */

import { renderHook, waitFor, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessageView } from "@/lib/chat/messages";

const sealed = vi.hoisted(() => ({
    opened: new Map<string, unknown>(),
    handed: [] as { channelId: string; rows: readonly unknown[] }[],
    opens: [] as { channelId: string; ids: string[] }[],
    keyListeners: new Set<(channelId: string) => void>(),
    failNext: 0
}));

vi.mock("@/lib/chat/e2ee/sealed-chat", () => ({
    sealedChatActive: () => true,
    sealedViewerId: () => "iris",
    onSealedChatActive: () => () => undefined,
    sealsSendsIn: async () => true,
    settleWaiting: () => undefined,
    forgetOpenedRows: () => undefined,
    keepOpenedRows: () => undefined,
    onKeysArrived: (listener: (channelId: string) => void) => {
        sealed.keyListeners.add(listener);
        return () => void sealed.keyListeners.delete(listener);
    },
    openedContent: (id: string) => sealed.opened.get(id),
    handSealed: (channelId: string, rows: readonly unknown[]) => void sealed.handed.push({ channelId, rows }),
    openSealed: async (channelId: string, refs: readonly { id: string }[]) => {
        sealed.opens.push({ channelId, ids: refs.map((ref) => ref.id) });
        if (sealed.failNext > 0) {
            sealed.failNext -= 1;
            throw new Error("the device did not start");
        }
        for (const ref of refs) sealed.opened.set(ref.id, { body: `opened ${ref.id}` });
        return new Map();
    }
}));

const sealedFiles = await import("@/lib/chat/e2ee/sealed-files");
const { autoOpens, unopenedFiles, useOpenedLast, LAST_RETRY_MS, AUTO_OPEN_FILE_BYTES } = await import("@/app/(app)/chat/opened-sealed");
const lasts = await import("@/app/(app)/chat/sealed-lasts");
const { dictationEngine } = await import("@/app/(app)/chat/dictation-logic");
const { MEDIA_DOWNLOAD_DEFAULTS } = await import("@/lib/chat/offline/media-download");

const key = "A".repeat(43);
const ref = (id: string, type: string, size: number) => ({ id, key, sha256: key, name: id, type, size });

beforeEach(() => {
    sealed.opened.clear();
    sealed.handed = [];
    sealed.opens = [];
    sealed.keyListeners.clear();
    sealed.failNext = 0;
    lasts.setLastsFetch(null);
});

afterEach(() => {
    vi.useRealTimers();
});

describe("which sealed files open by themselves (item 5)", () => {
    const always = { ...MEDIA_DOWNLOAD_DEFAULTS, photos: "always" as const, videos: "always" as const, files: "always" as const };

    it("opens pictures and small files, and leaves big ones and held authors for a tap", () => {
        expect(autoOpens(ref("p", "image/jpeg", 3_000_000), {}, always, "wifi")).toBe(true);
        expect(autoOpens(ref("v", "video/mp4", 80_000_000), {}, always, "wifi")).toBe(false);
        expect(autoOpens(ref("d", "application/pdf", AUTO_OPEN_FILE_BYTES + 1), {}, always, "wifi")).toBe(false);
        expect(autoOpens(ref("p", "image/jpeg", 3_000), { autoLoad: false }, always, "wifi")).toBe(false);
    });

    it("follows this device's media download settings and its network", () => {
        expect(autoOpens(ref("d", "application/pdf", 1_000), {}, MEDIA_DOWNLOAD_DEFAULTS, "cellular")).toBe(false);
        expect(autoOpens(ref("d", "application/pdf", 1_000), {}, MEDIA_DOWNLOAD_DEFAULTS, "wifi")).toBe(true);
        expect(autoOpens(ref("p", "image/png", 1_000), {}, { ...always, photos: "never" }, "wifi")).toBe(false);
    });

    it("never fetches back by itself a file let go for room, so a big window does not loop", () => {
        const urls: string[] = [];
        vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => `blob:${urls.push("x")}`, revokeObjectURL: () => undefined }));
        const first = "f1000000-0000-4000-8000-000000000001";
        const second = "f2000000-0000-4000-8000-000000000001";
        sealedFiles.keepLocalFile(first, { size: sealedFiles.KEPT_BYTES } as Blob);
        sealedFiles.keepLocalFile(second, { size: sealedFiles.KEPT_BYTES } as Blob);
        expect(sealedFiles.openedFileUrl(first)).toBeUndefined();
        expect(sealedFiles.fileEvicted(first)).toBe(true);
        sealed.opened.set("m1", { body: "", files: [ref(first, "image/png", 10)] });
        const message = { id: "m1", channelId: "c1", sealed: true, attachments: [{ id: first, sealed: true }] } as unknown as ChatMessageView;
        expect(unopenedFiles([message], (id) => sealed.opened.get(id) as never)).toEqual([]);
        vi.unstubAllGlobals();
    });
});

describe("a photo handed over with no type (item 9)", () => {
    it("is sealed as what its name says, as the composer decided", async () => {
        const sealing = await sealedFiles.sealForUpload(new File([new Uint8Array([1, 2, 3])], "IMG_0001.jpg", { type: "" }));
        expect(sealing.ref("f3000000-0000-4000-8000-000000000001").type).toBe("image/jpeg");
        expect(sealing.blob.size).toBeGreaterThan(3);
    });
});

describe("no dictation where apps are off (item 8)", () => {
    it("offers neither engine in a sealed or private conversation", () => {
        expect(dictationEngine({ browser: true, private: true, preferPrivate: true, appsOff: true })).toBeNull();
        expect(dictationEngine({ browser: true, private: false, preferPrivate: false, appsOff: true })).toBeNull();
        expect(dictationEngine({ browser: true, private: false, preferPrivate: false })).toBe("browser");
    });
});

describe("the list's last lines are asked together (item 14)", () => {
    it("fetches every row asked at once in one request, hands them over, then opens each conversation", async () => {
        const fetched: unknown[] = [];
        lasts.setLastsFetch(async (asked) => {
            fetched.push(asked);
            return { c1: [{ id: "m1" } as never], c2: [{ id: "m2" } as never] };
        });
        await Promise.all([lasts.openLast("c1", { id: "m1" }), lasts.openLast("c2", { id: "m2" }), lasts.openLast("c3", { id: "m3" })]);
        expect(fetched).toEqual([
            [
                { channelId: "c1", id: "m1" },
                { channelId: "c2", id: "m2" },
                { channelId: "c3", id: "m3" }
            ]
        ]);
        expect(sealed.handed.map((one) => one.channelId).sort()).toEqual(["c1", "c2"]);
        expect(sealed.opens.map((one) => one.channelId).sort()).toEqual(["c1", "c2", "c3"]);
    });

    it("opens each row the old way when the request fails", async () => {
        lasts.setLastsFetch(async () => null);
        await lasts.openLast("c1", { id: "m1" });
        expect(sealed.handed).toEqual([]);
        expect(sealed.opens).toEqual([{ channelId: "c1", ids: ["m1"] }]);
    });
});

describe("a conversation's last line tries again (item 11)", () => {
    it("after a failure, a while later, instead of 'Couldn't be opened' until the next message", async () => {
        lasts.setLastsFetch(async () => null);
        sealed.failNext = 1;
        const last = { body: "", sealedId: "s1" };
        const { result } = renderHook(() => useOpenedLast("c1", last));
        await waitFor(() => expect(result.current).toEqual({ ...last, sealedOpen: "failed" }));
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, LAST_RETRY_MS + 200));
        });
        await waitFor(() => expect(result.current?.sealedOpen).toBe("opened"));
        expect(result.current?.body).toBe("opened s1");
    }, 15_000);

    it("when keys reach this account in the conversation", async () => {
        lasts.setLastsFetch(async () => null);
        sealed.failNext = 1;
        const last = { body: "", sealedId: "s2" };
        const { result } = renderHook(() => useOpenedLast("c1", last));
        await waitFor(() => expect(result.current?.sealedOpen).toBe("failed"));
        act(() => {
            for (const listener of sealed.keyListeners) listener("c1");
        });
        await waitFor(() => expect(result.current?.sealedOpen).toBe("opened"));
    });
});
