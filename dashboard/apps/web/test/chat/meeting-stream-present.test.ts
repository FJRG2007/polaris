import { beforeEach, describe, expect, it, vi } from "vitest";

const { resolveSeat, findMany } = vi.hoisted(() => ({ resolveSeat: vi.fn(), findMany: vi.fn() }));

vi.mock("@polaris/db", () => ({ prisma: { meetingParticipant: { findMany, findFirst: vi.fn() } } }));
vi.mock("@/lib/chat/meeting-seat", () => ({ resolveSeat }));
vi.mock("@/lib/i18n/reader-words", () => ({ readerWords: async () => (key: string) => key }));

import { GET } from "@/app/api/chat/meetings/[meetingId]/stream/route";

const HUW = { id: "seat-huw", userId: "user-huw", name: "Huw" };

async function firstFrames(wanted: number): Promise<unknown[]> {
    const closing = new AbortController();
    const response = await GET(new Request("http://polaris.test/stream", { signal: closing.signal }), {
        params: Promise.resolve({ meetingId: "meeting-1" })
    });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const frames = (): string[] => text.split("\n\n").filter((part) => part.startsWith("data: "));
    while (frames().length < wanted) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
    }
    await reader.cancel();
    return frames().map((part) => JSON.parse(part.slice("data: ".length)));
}

describe("the meeting stream as it opens", () => {
    beforeEach(() => {
        findMany.mockReset().mockResolvedValue([HUW]);
    });

    it("names who is already seated, to somebody in the room", async () => {
        resolveSeat.mockResolvedValue({ participantId: "seat-gia", admission: "admitted" });
        expect(await firstFrames(2)).toEqual([
            { kind: "seated", participantId: "seat-gia", admission: "admitted" },
            { kind: "present", present: [HUW] }
        ]);
        expect(findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { meetingId: "meeting-1", leftAt: null, admission: "admitted" }
            })
        );
    });

    it("names nobody to somebody still at the door", async () => {
        resolveSeat.mockResolvedValue({ participantId: "seat-gia", admission: "waiting" });
        await firstFrames(1);
        expect(findMany).not.toHaveBeenCalled();
    });
});
