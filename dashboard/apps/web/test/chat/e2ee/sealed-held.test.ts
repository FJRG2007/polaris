/**
 * A page while sealed chat is held by the kill switch (docs/chat-e2ee-mls.md,
 * "The kill switch"): a conversation sealed already keeps sealing what is sent
 * into it, any other one sends plain, and an unanswered question never turns
 * into a plain send.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

// What the server answers of a conversation: "sealed" has its group, "open" is a public channel, "plain" neither.
// `device.sealingOf` is the server's answer, asked without a device (`askSealing`).
const device = vi.hoisted(() => ({
    sealingOf: vi.fn(async (channelId: string) => ({ sealed: channelId === "sealed", seals: channelId !== "open", open: channelId === "open" })),
    opened: vi.fn()
}));

vi.mock("@/lib/chat/e2ee/mls-client", async (original) => ({
    ...(await original<typeof import("@/lib/chat/e2ee/mls-client")>()),
    askSealing: (channelId: string) => device.sealingOf(channelId)
}));
// This build has no MLS binding: the sealing question must never need one.
vi.mock("@/lib/chat/e2ee/mls-browser", () => ({
    openBrowserDevice: async () => {
        device.opened();
        throw Object.assign(new Error("this build ships without the MLS WebAssembly binding"), { name: "MlsUnavailable" });
    }
}));
vi.mock("@/lib/chat/e2ee/account-key-client", () => ({ deviceAccountHpke: async () => null, setUpAccountKey: async () => false, onAccountKeyKept: () => () => undefined }));

import { configureSealedChat, sealedSendFailure, sealingChanging, sealsSendsIn } from "@/lib/chat/e2ee/sealed-chat";

afterEach(() => {
    configureSealedChat(null, { held: false });
    device.sealingOf.mockClear();
    device.opened.mockClear();
});

describe("without the MLS binding (BUG-0125)", () => {
    it("tells a plain conversation from a sealed one without opening the device", async () => {
        configureSealedChat("viewer-1", { held: false });
        // A conversation nobody chose in the pilot, and one sealed already.
        device.sealingOf.mockImplementationOnce(async () => ({ sealed: false, seals: false, open: false }));
        expect(await sealsSendsIn("unchosen")).toBe(false);
        device.sealingOf.mockImplementationOnce(async () => ({ sealed: true, seals: true, open: false }));
        expect(await sealsSendsIn("chosen")).toBe(true);
        expect(device.opened).not.toHaveBeenCalled();
    });

    it("shows a sealed send as not sent rather than keeping it waiting for a binding that never comes", () => {
        expect(sealedSendFailure(Object.assign(new Error("no binding"), { name: "MlsUnavailable" }))).toBe("refused");
        expect(sealedSendFailure(new TypeError("Failed to fetch"))).toBe("unreachable");
    });

    it("reads the server's answer as the device did", async () => {
        const { askSealing, sealingFrom } = await vi.importActual<typeof import("@/lib/chat/e2ee/mls-client")>("@/lib/chat/e2ee/mls-client");
        const transport = vi.fn(async () => ({ sealed: false, seals: false, open: false, group: null }));
        expect(await askSealing("plain", transport)).toEqual({ sealed: false, seals: false, open: false });
        expect(transport).toHaveBeenCalledWith({ op: "group", channelId: "plain" });
        expect(sealingFrom({ open: true, sealed: true, seals: false }, true)).toEqual({ sealed: false, seals: false, open: true });
        expect(sealingFrom({ group: { groupId: "g" }, sealed: true, seals: true }, false)).toEqual({ sealed: true, seals: true, open: false });
    });
});

describe("sealsSendsIn", () => {
    it("seals nothing with sealed chat off and everything while it is on", async () => {
        expect(await sealsSendsIn("plain")).toBe(false);
        configureSealedChat("viewer-1", { held: false });
        expect(await sealsSendsIn("plain")).toBe(true);
        // A public channel (encryption-policy.ts) seals nothing new, also while sealed chat is on.
        expect(await sealsSendsIn("open")).toBe(false);
    });

    it("while held, seals only into a conversation sealed already, asking once", async () => {
        configureSealedChat("viewer-1", { held: true });
        expect(await sealsSendsIn("sealed")).toBe(true);
        expect(await sealsSendsIn("plain")).toBe(false);
        expect(await sealsSendsIn("sealed")).toBe(true);
        expect(device.sealingOf).toHaveBeenCalledTimes(2);
    });

    it("keeps the held state for a caller that does not name it", async () => {
        configureSealedChat("viewer-1", { held: true });
        configureSealedChat("viewer-1");
        expect(await sealsSendsIn("plain")).toBe(false);
    });

    it("throws rather than answering plain when it cannot tell", async () => {
        configureSealedChat("viewer-1", { held: true });
        device.sealingOf.mockRejectedValueOnce(new Error("offline"));
        await expect(sealsSendsIn("sealed")).rejects.toThrow("offline");
        expect(await sealsSendsIn("sealed")).toBe(true);
    });

    it("past its minute, a send into a sealing conversation does not wait on asking again; a plain answer always does", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            configureSealedChat("viewer-1", { held: false });
            expect(await sealsSendsIn("plain")).toBe(true);
            expect(await sealsSendsIn("open")).toBe(false);
            vi.setSystemTime(Date.now() + 61_000);
            // The server is slow to answer: the kept "seal" answers at once, and is asked again beside it.
            let answer: (value: { sealed: boolean; seals: boolean; open: boolean }) => void = () => undefined;
            device.sealingOf.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
            expect(await sealsSendsIn("plain")).toBe(true);
            // Asked beside it (the client module is imported first, so the question leaves a tick later).
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(device.sealingOf).toHaveBeenCalledTimes(3);
            // It turned public meanwhile: the next send hears it.
            answer({ sealed: false, seals: false, open: true });
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(await sealsSendsIn("plain")).toBe(false);
            // An answer that sends in the clear is never used past its minute.
            device.sealingOf.mockImplementationOnce(async () => ({ sealed: false, seals: true, open: false }));
            expect(await sealsSendsIn("open")).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it("holds a send made while the pilot switch is on its way, and asks again once it lands", async () => {
        configureSealedChat("viewer-1", { held: false });
        // Not chosen yet: the page is told "plain" and keeps that answer.
        device.sealingOf.mockImplementationOnce(async () => ({ sealed: false, seals: false, open: false }));
        expect(await sealsSendsIn("switching")).toBe(false);
        let land: () => void = () => undefined;
        sealingChanging("switching", new Promise<void>((resolve) => (land = resolve)));
        let answered: boolean | null = null;
        const send = sealsSendsIn("switching").then((seals) => (answered = seals));
        await new Promise((resolve) => setTimeout(resolve, 0));
        // Nothing is decided on the answer from before the switch.
        expect(answered).toBeNull();
        device.sealingOf.mockImplementationOnce(async () => ({ sealed: true, seals: true, open: false }));
        land();
        expect(await send).toBe(true);
    });

    it("lets sends go on after a switch the server refused", async () => {
        configureSealedChat("viewer-1", { held: false });
        sealingChanging("refused", Promise.reject(new Error("not allowed")));
        device.sealingOf.mockImplementationOnce(async () => ({ sealed: false, seals: false, open: false }));
        expect(await sealsSendsIn("refused")).toBe(false);
    });
});
