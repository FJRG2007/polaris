/** Talking to a TV from Places: the voice search opened, spoken into and closed on the TV's warm connection. */

import { beforeEach, describe, expect, it, vi } from "vitest";

let features = 8;
let session: number | null = null;
const voiceStart = vi.fn(async () => {
    session = 5;
    return 5;
});
const voiceSend = vi.fn();
const voiceEnd = vi.fn(() => {
    session = null;
});
const openRemote = vi.fn(async () => ({
    key: vi.fn(),
    status: () => ({ on: true }),
    features: () => features,
    voiceStart,
    voiceSend,
    voiceEnd,
    voiceSession: () => session,
    alive: () => true,
    close: () => undefined
}));

vi.mock("@/lib/cast/android-tv", async (original) => ({
    ...(await original<typeof import("@/lib/cast/android-tv")>()),
    openRemote
}));

const target = { protocol: "androidtv", address: "192.168.1.21", cert: "c", key: "k" } as const;
const audio = Buffer.alloc(16).toString("base64");

beforeEach(() => {
    features = 8;
    session = null;
    vi.clearAllMocks();
});

describe("talking to an Android TV", () => {
    it("opens its voice search, sends what was said and closes it", async () => {
        const tv = await import("@/lib/cast/tv-control");
        await tv.tvVoice(target, { step: "start" });
        await tv.tvVoice(target, { step: "audio", audio });
        await tv.tvVoice(target, { step: "end" });
        expect(voiceStart).toHaveBeenCalledTimes(1);
        expect(voiceSend).toHaveBeenCalledWith(5, expect.any(Buffer));
        expect(voiceEnd).toHaveBeenCalledWith(5);
    });

    it("refuses audio with no voice search open, and audio of another shape", async () => {
        const tv = await import("@/lib/cast/tv-control");
        await expect(tv.tvVoice(target, { step: "audio", audio })).rejects.toThrow(
            "stopped listening"
        );
        await tv.tvVoice(target, { step: "start" });
        const odd = Buffer.alloc(3).toString("base64");
        await expect(tv.tvVoice(target, { step: "audio", audio: odd })).rejects.toThrow();
        const long = Buffer.alloc(tv.TV_VOICE_STEP_BYTES + 2).toString("base64");
        await expect(tv.tvVoice(target, { step: "audio", audio: long })).rejects.toThrow();
        expect(voiceSend).not.toHaveBeenCalled();
    });

    it("refuses a TV that does not listen, and a Roku", async () => {
        const tv = await import("@/lib/cast/tv-control");
        features = 4;
        await expect(tv.tvVoice(target, { step: "start" })).rejects.toThrow("cannot be talked to");
        await expect(
            tv.tvVoice({ protocol: "roku", address: "192.168.1.22" }, { step: "start" })
        ).rejects.toThrow("cannot be talked to");
        expect(voiceStart).not.toHaveBeenCalled();
    });

    it("says when the TV did not start listening", async () => {
        const tv = await import("@/lib/cast/tv-control");
        voiceStart.mockRejectedValueOnce(new Error("The TV did not start listening"));
        await expect(tv.tvVoice(target, { step: "start" })).rejects.toThrow("Try again");
    });
});
