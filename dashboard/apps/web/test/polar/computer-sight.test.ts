import { describe, expect, it, vi } from "vitest";
import { createComputerSight } from "@/lib/polar/computer-sight";

const track = () => {
    const drawn: string[] = [];
    return { drawn, env: { track: () => ({ track: { stop: vi.fn() } as unknown as MediaStreamTrack, draw: (url: string) => void drawn.push(url) }) } };
};

describe("what a live conversation sees of the computer", () => {
    it("hands each picture out once, and only when one was asked for", async () => {
        const video = track();
        const glance = vi.fn(async () => ({ image: "QUJD", text: "Window: A", app: "A", blocked: null }));
        const sight = createComputerSight(glance, video.env);
        expect(sight.source.frame()).toBeNull();
        expect(glance).not.toHaveBeenCalled();
        sight.source.renew();
        await vi.waitFor(() => expect(video.drawn).toHaveLength(1));
        expect(sight.source.frame()).toBe("data:image/jpeg;base64,QUJD");
        expect(sight.source.frame()).toBeNull();
        await expect(sight.source.fresh()).resolves.toBe("data:image/jpeg;base64,QUJD");
        expect(sight.source.frame()).toBeNull();
    });

    it("shows nothing while a protected app does", async () => {
        const video = track();
        const sight = createComputerSight(async () => ({ image: null, text: null, app: null, blocked: "protected" }), video.env);
        await expect(sight.source.fresh()).resolves.toBeNull();
        await expect(sight.describe()).resolves.toBeNull();
        expect(video.drawn).toEqual([]);
    });
});
