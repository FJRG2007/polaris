/**
 * BUG-0397: the share picker held the main process for 7-12 s a listing on a
 * Windows machine, and every stall of the app lined up with one. Pinned here:
 * captures never run side by side, the same question asked twice in a moment
 * is one capture, a slow picture round of the windows makes the next ones
 * names-only for a while, and a capture that never ends answers nothing
 * instead of holding the picker.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSources = vi.fn();

vi.mock("electron", () => ({
    BrowserWindow: {},
    desktopCapturer: { getSources: (options: unknown) => getSources(options) },
    dialog: {},
    session: { defaultSession: { setDisplayMediaRequestHandler: () => undefined } },
    webContents: {}
}));
vi.mock("@/main/permissions", () => ({ allowPermission: () => true }));

const { listShareSources, windowPicturesPaused } = await import("@/main/screen-share");

const empty = { isEmpty: () => true, toJPEG: () => Buffer.from(""), resize: () => ({ toDataURL: () => "" }) };
const SOURCES = [
    { id: "screen:0:0", name: "Screen 1", thumbnail: empty, appIcon: null, display_id: "1" },
    { id: "window:1:0", name: "Editor", thumbnail: empty, appIcon: null, display_id: "" }
];

describe.runIf(process.platform !== "darwin")("the share picker on a slow machine", () => {
    beforeEach(() => {
        getSources.mockReset();
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    });
    afterEach(() => vi.useRealTimers());

    it("runs one capture at a time, never two side by side", async () => {
        let running = 0;
        let most = 0;
        getSources.mockImplementation(async () => {
            running += 1;
            most = Math.max(most, running);
            await new Promise((resolve) => setImmediate(resolve));
            running -= 1;
            return SOURCES;
        });
        await Promise.all([
            listShareSources({ thumbnails: false }),
            listShareSources({ thumbnails: true, kind: "screen" }),
            listShareSources({ thumbnails: true, kind: "window" })
        ]);
        expect(getSources).toHaveBeenCalledTimes(3);
        expect(most).toBe(1);
    });

    it("answers the same question asked again a moment later from the same capture", async () => {
        vi.setSystemTime(Date.now() + 60_000);
        getSources.mockResolvedValue(SOURCES);
        await listShareSources({ thumbnails: false });
        await listShareSources({ thumbnails: false });
        expect(getSources).toHaveBeenCalledTimes(1);
        vi.setSystemTime(Date.now() + 3_000);
        await listShareSources({ thumbnails: false });
        expect(getSources).toHaveBeenCalledTimes(2);
    });

    it("answers nothing when a capture never ends, so the picker is not held on it", async () => {
        vi.setSystemTime(Date.now() + 60_000);
        getSources.mockReturnValue(new Promise(() => undefined));
        const listed = listShareSources({ thumbnails: true, kind: "screen" });
        await vi.advanceTimersByTimeAsync(8_000);
        await expect(listed).resolves.toBeNull();
        await vi.advanceTimersByTimeAsync(22_000);
    });

    it("lists the windows by name for a while after filming them held the app, and keeps the screens' pictures", async () => {
        vi.setSystemTime(Date.now() + 60_000);
        getSources.mockImplementation(async (options: { thumbnailSize: { width: number; }; types: string[]; }) => {
            // Filming the windows holds the main process for seconds.
            if (options.types.includes("window") && options.thumbnailSize.width > 0) vi.setSystemTime(Date.now() + 7_000);
            return SOURCES;
        });
        expect(windowPicturesPaused()).toBe(false);
        await listShareSources({ thumbnails: true, kind: "window" });
        expect(windowPicturesPaused()).toBe(true);
        getSources.mockClear();
        vi.setSystemTime(Date.now() + 10_000);
        await listShareSources({ thumbnails: true, kind: "window" });
        expect(getSources).toHaveBeenLastCalledWith({ types: ["window"], thumbnailSize: { width: 0, height: 0 } });
        await listShareSources({ thumbnails: true, kind: "screen" });
        expect(getSources).toHaveBeenLastCalledWith({ types: ["screen"], thumbnailSize: { width: 320, height: 180 } });
        vi.setSystemTime(Date.now() + 5 * 60_000);
        expect(windowPicturesPaused()).toBe(false);
    });

    it("marks the windows names-only when filming them runs past the answer, and starts nothing until it ends", async () => {
        vi.setSystemTime(Date.now() + 10 * 60_000);
        expect(windowPicturesPaused()).toBe(false);
        let finish: (sources: typeof SOURCES) => void = () => undefined;
        getSources.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
        const listed = listShareSources({ thumbnails: true, kind: "window" });
        await vi.advanceTimersByTimeAsync(8_000);
        await expect(listed).resolves.toBeNull();
        expect(windowPicturesPaused()).toBe(true);
        getSources.mockResolvedValue(SOURCES);
        const next = listShareSources({ thumbnails: true, kind: "screen" });
        await vi.advanceTimersByTimeAsync(2_000);
        expect(getSources).toHaveBeenCalledTimes(1);
        finish(SOURCES);
        await expect(next).resolves.not.toBeNull();
        expect(getSources).toHaveBeenCalledTimes(2);
    });
});
