// @vitest-environment jsdom
/**
 * Sharing a screen to a TV: what the sender publishes, and what the TV's page
 * draws it with.
 */

import { BLANK_POSTER, playAtOnce } from "@/app/tv-show/tv-video";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startTvShare, stopTvShare, tvShare } from "@/components/cast/tv-screen-share";

const published: { kind: string; hint: string; options: Record<string, unknown> }[] = [];
const openScreen = vi.fn();

vi.mock("@/app/(app)/chat/call-media", () => ({
    openScreen: (video: unknown) => openScreen(video)
}));
vi.mock("@/app/(app)/chat/call-address", () => ({ callServerUrl: (url: string) => url }));
vi.mock("livekit-client", () => ({
    Room: class {
        localParticipant = {
            publishTrack: async (
                track: { kind: string; contentHint: string },
                options: Record<string, unknown>
            ) => {
                published.push({ kind: track.kind, hint: track.contentHint, options });
            }
        };
        async connect() {}
        async disconnect() {}
    },
    Track: { Source: { ScreenShare: "screen_share", ScreenShareAudio: "screen_share_audio" } }
}));

const track = (kind: string) => ({ kind, contentHint: "", stop: vi.fn(), addEventListener: vi.fn() });

afterEach(() => {
    stopTvShare();
    vi.unstubAllGlobals();
    published.length = 0;
});

describe("sharing a screen to a TV", () => {
    it("asks for sixty frames and publishes moving H.264 that keeps them", async () => {
        const video = track("video");
        const audio = track("audio");
        openScreen.mockResolvedValue({
            getTracks: () => [video, audio],
            getVideoTracks: () => [video]
        });
        vi.stubGlobal("fetch", async () =>
            Response.json({ session: { id: "s" }, call: { url: "/livekit", token: "t" } })
        );

        await startTvShare({ keyId: "k", name: "TV" }, "Screen", "failed");

        expect(openScreen).toHaveBeenCalledWith(
            expect.objectContaining({ frameRate: { ideal: 60, max: 60 } })
        );
        expect(tvShare()?.phase).toBe("waiting");
        expect(published).toEqual([
            {
                kind: "video",
                hint: "motion",
                options: {
                    source: "screen_share",
                    videoCodec: "h264",
                    screenShareEncoding: { maxBitrate: 10_000_000, maxFramerate: 60 },
                    degradationPreference: "maintain-framerate",
                    simulcast: false
                }
            },
            {
                kind: "audio",
                hint: "",
                options: {
                    source: "screen_share_audio",
                    dtx: false,
                    audioPreset: { maxBitrate: 96_000 }
                }
            }
        ]);
    });
});

describe("the TV's video", () => {
    it("has a poster that is an image the browser draws nothing for", () => {
        expect(BLANK_POSTER.startsWith("data:image/gif;base64,")).toBe(true);
    });

    it("asks the receiver not to hold media back, with whichever name it has", () => {
        const current = { jitterBufferTarget: null as number | null };
        const older = { playoutDelayHint: null as number | null };
        playAtOnce(current as unknown as RTCRtpReceiver);
        playAtOnce(older as unknown as RTCRtpReceiver);
        playAtOnce(undefined);
        expect(current.jitterBufferTarget).toBe(0);
        expect(older.playoutDelayHint).toBe(0);
    });
});
