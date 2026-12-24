/**
 * A screen open on a conversation is told when what `sealsSendsIn` answers for
 * it may have changed - sealed by the switch here, by a plain send the server
 * refused as sealed - so what it drew from the old answer (Polar, app commands,
 * the pickers that cannot seal) follows it rather than the answer at opening.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const device = vi.hoisted(() => ({
    sealingOf: vi.fn(async () => ({ sealed: false, seals: false, open: false }))
}));

vi.mock("@/lib/chat/e2ee/mls-client", async (original) => ({
    ...(await original<typeof import("@/lib/chat/e2ee/mls-client")>()),
    askSealing: () => device.sealingOf()
}));
vi.mock("@/lib/chat/e2ee/mls-browser", () => ({
    openBrowserDevice: async () => {
        throw Object.assign(new Error("no binding"), { name: "MlsUnavailable" });
    }
}));
vi.mock("@/lib/chat/e2ee/account-key-client", () => ({ deviceAccountHpke: async () => null, setUpAccountKey: async () => false, onAccountKeyKept: () => () => undefined }));

import { configureSealedChat, forgetSealing, onSealingChanged, sealingChanging, sealsSendsIn } from "@/lib/chat/e2ee/sealed-chat";

afterEach(() => {
    configureSealedChat(null, { held: false });
    device.sealingOf.mockReset();
    device.sealingOf.mockImplementation(async () => ({ sealed: false, seals: false, open: false }));
});

describe("onSealingChanged", () => {
    it("is told when a plain send found the conversation sealed (its answer forgotten)", () => {
        const heard: string[] = [];
        const stop = onSealingChanged((channelId) => heard.push(channelId));
        forgetSealing("c1");
        stop();
        forgetSealing("c2");
        expect(heard).toEqual(["c1"]);
    });

    it("is told once the switch here is answered, and the next question is asked afresh", async () => {
        configureSealedChat("viewer-1", { held: true });
        expect(await sealsSendsIn("c1")).toBe(false);
        const heard: string[] = [];
        const stop = onSealingChanged((channelId) => heard.push(channelId));
        device.sealingOf.mockImplementation(async () => ({ sealed: true, seals: true, open: false }));
        sealingChanging("c1", Promise.resolve());
        expect(await sealsSendsIn("c1")).toBe(true);
        stop();
        expect(heard).toContain("c1");
    });
});
