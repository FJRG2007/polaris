import { beforeEach, describe, expect, it, vi } from "vitest";

const openSealed = vi.fn();
const noteOpened = vi.fn();
vi.mock("@/lib/chat/e2ee/sealed-chat", () => ({ configureSealedChat: vi.fn(), openSealed }));
vi.mock("@/lib/chat/e2ee/sealed-delivered", () => ({ noteOpened }));

const { openWaiting } = await import("@/lib/chat/e2ee/sealed-waiting");

describe("sealed messages still waiting for their second tick", () => {
    beforeEach(() => vi.clearAllMocks());

    it("opens them and names every one that opened, together", async () => {
        openSealed.mockResolvedValue(
            new Map([
                ["older", { body: "a" }],
                ["locked", null],
                ["newer", { body: "b" }]
            ])
        );
        await openWaiting("me", [{ channelId: "c", ids: ["older", "locked", "newer"] }]);
        expect(openSealed).toHaveBeenCalledWith("c", ["older", "locked", "newer"]);
        expect(noteOpened).toHaveBeenCalledWith("c", ["older", "newer"]);
    });
});
