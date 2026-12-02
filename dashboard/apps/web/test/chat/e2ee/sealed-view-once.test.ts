/**
 * View once in an end-to-end encrypted conversation (BUG-0108): the file is
 * sealed like any other, the server is told only which uploads are view-once
 * and their timers, and the reader's page never fetches or draws it - the key
 * from the seal goes to the phone app's own screen.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    sealedWith: [] as Record<string, unknown>[],
    kept: [] as string[],
    sent: [] as Record<string, unknown>[]
}));

vi.mock("@/app/(app)/chat/video-poster", () => ({ posterFor: async () => null }));
vi.mock("@/app/(app)/chat/media-measure", () => ({ measureMedia: async () => ({ w: 10, h: 10 }) }));
vi.mock("@/components/transfers/move-file", () => ({
    sendFile: async () => ({ ok: true, status: 200, body: JSON.stringify({ id: `00000000-0000-4000-8000-00000000000${state.sealedWith.length}` }) })
}));
vi.mock("@/lib/chat/e2ee/sealed-files", () => ({
    sealForUpload: async (file: File, extra: Record<string, unknown>) => {
        state.sealedWith.push(extra);
        return { blob: new Blob(["sealed"]), ref: (id: string) => ({ id, name: file.name, type: file.type }) };
    },
    keepLocalFile: (id: string) => state.kept.push(id)
}));
vi.mock("@/lib/chat/e2ee/sealed-chat", () => ({
    sealsSendsIn: async () => true,
    sendSealedMessage: async (input: Record<string, unknown>) => {
        state.sent.push(input);
        return "message-id";
    }
}));

import { viewOnceTextFile } from "@/lib/chat/view-once-choice";
import { sendWithFiles } from "@/app/(app)/chat/send-with-files";

const base = {
    channelId: "11111111-1111-4111-8111-111111111111",
    body: "",
    notUploaded: () => "not uploaded",
    notSent: "not sent"
};

beforeEach(() => {
    state.sealedWith = [];
    state.kept = [];
    state.sent = [];
});

describe("sending a view-once file sealed", () => {
    it("sends a view-once text instead of refusing it", async () => {
        const outcome = await sendWithFiles({
            ...base,
            files: [viewOnceTextFile("Message")!],
            viewOnce: [{ index: 0, seconds: null, captured: null }]
        });
        expect(outcome).toBe("sent");
        expect(state.sent[0]!.viewOnce).toEqual([{ index: 0, seconds: null, captured: null }]);
        expect(state.sent[0]!.files).toHaveLength(1);
    });

    it("seals nothing beside a view-once photo and keeps no copy on the sender's page", async () => {
        const outcome = await sendWithFiles({
            ...base,
            files: [new File(["a"], "a.png", { type: "image/png" }), new File(["b"], "b.png", { type: "image/png" })],
            spoilers: [0],
            viewOnce: [{ index: 0, seconds: 5, captured: "camera" }]
        });
        expect(outcome).toBe("sent");
        expect(state.sealedWith[0]).toEqual({});
        expect(state.sealedWith[1]).toMatchObject({ shape: { w: 10, h: 10 } });
        expect(state.kept).toEqual(["00000000-0000-4000-8000-000000000002"]);
        expect(state.sent[0]!.viewOnce).toEqual([{ index: 0, seconds: 5, captured: "camera" }]);
    });

    it("never schedules one", async () => {
        const outcome = await sendWithFiles({
            ...base,
            files: [new File(["a"], "a.png", { type: "image/png" })],
            viewOnce: [{ index: 0, seconds: 5, captured: null }],
            sendAt: new Date(Date.now() + 3_600_000).toISOString()
        });
        expect(outcome).toEqual({ error: "not sent" });
        expect(state.sent).toHaveLength(0);
    });
});
