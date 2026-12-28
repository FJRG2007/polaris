import { beforeEach, describe, expect, it, vi } from "vitest";

const startCall = vi.hoisted(() => vi.fn());

vi.mock("@/app/(app)/chat/call-requests", () => ({ startCall }));

const { askForSeat, takeSeat } = await import("@/app/(app)/chat/call-answer");

beforeEach(() => {
    startCall.mockReset();
    startCall.mockImplementation(async () => ({ meetingId: "m" }));
});

describe("answering a call", () => {
    it("asks for the seat at the press, and the conversation takes that request over", async () => {
        askForSeat("m", "c");
        await expect(takeSeat("m", "c")).resolves.toEqual({ meetingId: "m" });
        expect(startCall).toHaveBeenCalledTimes(1);
    });

    it("asks again once taken, or for another call, as when the address was opened directly", async () => {
        askForSeat("m", "c");
        void takeSeat("other", "d");
        void takeSeat("m", "c");
        expect(startCall.mock.calls).toEqual([["c"], ["d"], ["c"]]);
    });
});
