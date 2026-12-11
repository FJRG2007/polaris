/**
 * The page's share picker opens at once and asks for the list twice: names
 * first, which is the cheaper call, then pictures. Asserted on what each ask
 * hands `desktopCapturer`, since the cost is in that call.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const getSources = vi.fn();
let displayHandler: unknown = null;

vi.mock("electron", () => ({
    BrowserWindow: {},
    desktopCapturer: { getSources: (options: unknown) => getSources(options) },
    dialog: {},
    session: { defaultSession: { setDisplayMediaRequestHandler: (handler: unknown) => (displayHandler = handler) } },
    webContents: {}
}));
vi.mock("@/main/permissions", () => ({ allowPermission: () => true }));

const { chooseShare, hideFromSharing, installScreenShare, listShareSources } = await import("@/main/screen-share");

const toJPEG = vi.fn(() => Buffer.from("jpeg"));
const image = (empty: boolean) => ({
    isEmpty: () => empty,
    toJPEG,
    resize: () => ({ toDataURL: () => "data:image/png;base64,aWNvbg==" })
});

describe.runIf(process.platform !== "darwin")("listing what can be shared", () => {
    beforeEach(() => {
        getSources.mockReset();
        getSources.mockResolvedValue([
            { id: "window:1:0", name: " Editor ", thumbnail: image(true), appIcon: null, display_id: "" },
            { id: "screen:0:0", name: "Screen 1", thumbnail: image(true), appIcon: null, display_id: "1" }
        ]);
    });

    it("asks for names only, with no pictures or icons, when told to", async () => {
        const listed = await listShareSources({ thumbnails: false });
        expect(getSources).toHaveBeenCalledWith({ types: ["screen", "window"], thumbnailSize: { width: 0, height: 0 } });
        expect(listed?.sources.map((source) => [source.id, source.kind, source.name, source.thumbnail])).toEqual([
            ["screen:0:0", "screen", "Screen 1", null],
            ["window:1:0", "window", "Editor", null]
        ]);
    });

    it("leaves this app's own helper windows out, for as long as they are open", async () => {
        let close = () => undefined as unknown;
        hideFromSharing({ getMediaSourceId: () => "window:1:0", once: (_event, listener) => (close = listener) });
        const listed = await listShareSources({ thumbnails: false });
        expect(listed?.sources.map((source) => source.id)).toEqual(["screen:0:0"]);
        close();
        const after = await listShareSources({ thumbnails: false });
        expect(after?.sources.map((source) => source.id)).toEqual(["screen:0:0", "window:1:0"]);
    });

    it("asks for pictures and icons by default, as an older page expects", async () => {
        await listShareSources();
        expect(getSources).toHaveBeenCalledWith(
            expect.objectContaining({ thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: true })
        );
    });

    it("reads the windows' icons on the first picture round and reuses them after", async () => {
        const start = Date.now() + 3_600_000;
        await listShareSources({ thumbnails: true }, start);
        await listShareSources({ thumbnails: true }, start + 10_000);
        expect(getSources.mock.calls[0]?.[0]).toMatchObject({ fetchWindowIcons: true });
        expect(getSources.mock.calls[1]?.[0]).not.toHaveProperty("fetchWindowIcons");
        await listShareSources({ thumbnails: true }, start + 70_000);
        expect(getSources.mock.calls[2]?.[0]).toMatchObject({ fetchWindowIcons: true });
    });

    it("films only the kind on screen, and keeps what it knew of the other", async () => {
        installScreenShare(() => "https://polaris.example");
        await listShareSources({ thumbnails: false });
        getSources.mockResolvedValue([
            { id: "screen:0:0", name: "Screen 1", thumbnail: image(true), appIcon: null, display_id: "1" }
        ]);
        getSources.mockClear();
        await listShareSources({ thumbnails: true, kind: "screen" }, Date.now() + 7_200_000);
        expect(getSources).toHaveBeenCalledWith({ types: ["screen"], thumbnailSize: { width: 320, height: 180 } });
        // The window listed by name before is still shared without a new listing.
        getSources.mockClear();
        chooseShare("window:1:0", false);
        const granted = await new Promise<unknown>((resolve) =>
            (displayHandler as (request: object, callback: (streams: unknown) => void) => void)(
                { videoRequested: true, audioRequested: false, securityOrigin: "https://polaris.example", frame: null },
                resolve
            )
        );
        expect(getSources).not.toHaveBeenCalled();
        expect(granted).toEqual({ video: { id: "window:1:0", name: "Editor" } });
    });

    it("shares a source the picker listed without listing everything again", async () => {
        installScreenShare(() => "https://polaris.example");
        await listShareSources({ thumbnails: false });
        getSources.mockClear();
        chooseShare("window:1:0", false);
        const granted = await new Promise<unknown>((resolve) =>
            (displayHandler as (request: object, callback: (streams: unknown) => void) => void)(
                { videoRequested: true, audioRequested: false, securityOrigin: "https://polaris.example", frame: null },
                resolve
            )
        );
        expect(getSources).not.toHaveBeenCalled();
        expect(granted).toEqual({ video: { id: "window:1:0", name: "Editor" } });
    });

    it("never asks for a picture larger than a tile, on any round", async () => {
        await listShareSources({ thumbnails: false });
        await listShareSources({ thumbnails: true, kind: "window" });
        await listShareSources({ thumbnails: true, kind: "screen" });
        await listShareSources();
        for (const [options] of getSources.mock.calls as [{ thumbnailSize: { width: number; height: number; }; }][]) {
            expect(options.thumbnailSize.width).toBeLessThanOrEqual(320);
            expect(options.thumbnailSize.height).toBeLessThanOrEqual(180);
        }
    });

    it("films once when two rounds of the same kind overlap", async () => {
        let release = (_value: unknown) => undefined as unknown;
        getSources.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
        const first = listShareSources({ thumbnails: true, kind: "window" }, Date.now() + 9_000_000);
        const second = listShareSources({ thumbnails: true, kind: "window" }, Date.now() + 9_000_000);
        release([{ id: "window:1:0", name: "Editor", thumbnail: image(false), appIcon: null, display_id: "" }]);
        const [one, two] = await Promise.all([first, second]);
        expect(getSources).toHaveBeenCalledTimes(1);
        expect(one?.sources).toEqual(two?.sources);
    });

    it("lists screens first, then windows, and turns many into pictures a few at a time", async () => {
        const windows = Array.from({ length: 30 }, (_, index) => ({
            id: `window:${index + 10}:0`, name: `Window ${index}`, thumbnail: image(false), appIcon: null, display_id: ""
        }));
        getSources.mockResolvedValue([...windows, { id: "screen:0:0", name: "Screen 1", thumbnail: image(false), appIcon: null, display_id: "1" }]);
        const immediate = vi.spyOn(globalThis, "setImmediate");
        const listed = await listShareSources({ thumbnails: true }, Date.now() + 10_000_000);
        expect(listed?.sources[0]?.id).toBe("screen:0:0");
        expect(listed?.sources).toHaveLength(31);
        expect(listed?.sources.every((source) => source.thumbnail?.startsWith("data:image/jpeg;base64,"))).toBe(true);
        expect(immediate.mock.calls.length).toBeGreaterThanOrEqual(3);
        immediate.mockRestore();
    });

    it("stops making pictures once something is picked, and keeps the names", async () => {
        let release = (_value: unknown) => undefined as unknown;
        getSources.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
        toJPEG.mockClear();
        const round = listShareSources({ thumbnails: true, kind: "window" }, Date.now() + 11_000_000);
        chooseShare("window:1:0", false);
        release([{ id: "window:1:0", name: "Editor", thumbnail: image(false), appIcon: null, display_id: "" }]);
        const listed = await round;
        expect(toJPEG).not.toHaveBeenCalled();
        expect(listed?.sources.map((source) => [source.id, source.thumbnail])).toEqual([["window:1:0", null]]);
    });
});
