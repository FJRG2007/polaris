/**
 * The frame a video's tile shows survives the tile: opening a clip and coming
 * back to the folder paints the same frames without drawing them again.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    cachedStill,
    dropStills,
    encodeStill,
    loseInterest,
    pictureArrived,
    rememberPicture,
    stillFailed,
    stillFor,
    stillKey
} from "@/lib/drive/video-still";

const key = (name: string, version = "1-10") => stillKey(`/api/drive/download?p=${name}`, version);

beforeEach(() => {
    dropStills();
    vi.useRealTimers();
});

describe("the picture a still is written as", () => {
    it("is webp, or jpeg where the browser answers webp with a png", () => {
        const browser = (writes: readonly string[]) => ({
            toDataURL: (type = "image/png") =>
                `data:${writes.includes(type) ? type : "image/png"};base64,AAAA`
        });
        expect(encodeStill(browser(["image/webp", "image/jpeg"]))).toMatch(/^data:image\/webp/);
        expect(encodeStill(browser(["image/jpeg"]))).toMatch(/^data:image\/jpeg/);
    });
});

describe("a video's still", () => {
    it("is held after it is drawn and answers the next mount at once", async () => {
        const draw = vi.fn(async () => "data:image/webp;base64,AAAA");
        await stillFor(key("a.mp4"), draw);
        expect(cachedStill(key("a.mp4"))).toBe("data:image/webp;base64,AAAA");
        await stillFor(key("a.mp4"), draw);
        expect(draw).toHaveBeenCalledTimes(1);
    });

    it("is a different one when the file changed", async () => {
        const draw = vi.fn(async () => "data:image/webp;base64,AAAA");
        await stillFor(key("a.mp4", "1-10"), draw);
        expect(cachedStill(key("a.mp4", "2-10"))).toBeNull();
        await stillFor(key("a.mp4", "2-10"), draw);
        expect(draw).toHaveBeenCalledTimes(2);
    });

    it("is drawn once when two tiles ask for it together", async () => {
        const draw = vi.fn(async () => "data:image/webp;base64,BBBB");
        await Promise.all([stillFor(key("b.mp4"), draw), stillFor(key("b.mp4"), draw)]);
        expect(draw).toHaveBeenCalledTimes(1);
    });

    it("draws only a few at a time", async () => {
        let running = 0;
        let most = 0;
        const draw = async () => {
            running += 1;
            most = Math.max(most, running);
            await new Promise((resolve) => setTimeout(resolve, 5));
            running -= 1;
            return "data:image/webp;base64,CC";
        };
        await Promise.all(
            Array.from({ length: 12 }, (_, index) => stillFor(key(`${index}.mp4`), draw))
        );
        expect(most).toBeLessThanOrEqual(3);
    });

    it("does not open a clip nobody wants any more", async () => {
        const gate: { open: () => void } = { open: () => undefined };
        const hold = new Promise<void>((resolve) => (gate.open = resolve));
        const slow = async () => {
            await hold;
            return "data:image/webp;base64,DD";
        };
        const busy = ["1", "2", "3"].map((name) => stillFor(key(name), slow));
        const skipped = vi.fn(async () => "data:image/webp;base64,EE");
        const waiting = stillFor(key("late.mp4"), skipped);
        loseInterest(key("late.mp4"));
        gate.open();
        await Promise.all(busy);
        expect(await waiting).toBeUndefined();
        expect(skipped).not.toHaveBeenCalled();
        expect(cachedStill(key("late.mp4"))).toBeNull();
    });

    it("remembers a file that could not be drawn, for a moment", async () => {
        vi.useFakeTimers();
        await stillFor(key("bad.mp4"), async () => null);
        expect(stillFailed(key("bad.mp4"))).toBe(true);
        vi.advanceTimersByTime(61_000);
        expect(stillFailed(key("bad.mp4"))).toBe(false);
    });

    it("stops being trusted after its age limit", async () => {
        vi.useFakeTimers();
        await stillFor(key("old.mp4"), async () => "data:image/webp;base64,FF");
        vi.advanceTimersByTime(11 * 60 * 1000);
        expect(cachedStill(key("old.mp4"))).toBeNull();
    });

    it("is gone once the account is forgotten", async () => {
        await stillFor(key("c.mp4"), async () => "data:image/webp;base64,GG");
        rememberPicture("/api/drive/thumbnail?p=x.png&v=1");
        dropStills();
        expect(cachedStill(key("c.mp4"))).toBeNull();
        expect(pictureArrived("/api/drive/thumbnail?p=x.png&v=1")).toBe(false);
    });
});
