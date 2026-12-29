/**
 * BUG-0493: the page's `getDisplayMedia` waits on this handler. A listing that
 * never ends must still answer it, with a refusal the page words.
 */

import { describe, expect, it, vi } from "vitest";

let handler: (request: unknown, callback: (streams: unknown) => void) => void;

vi.mock("electron", () => ({
    BrowserWindow: {},
    desktopCapturer: { getSources: () => new Promise(() => undefined) },
    dialog: {},
    session: {
        defaultSession: {
            setDisplayMediaRequestHandler: (installed: typeof handler) => void (handler = installed)
        }
    },
    webContents: {}
}));
vi.mock("@/main/permissions", () => ({ allowPermission: () => true }));

const { chooseShare, installScreenShare } = await import("@/main/screen-share");

describe("a share whose listing never ends", () => {
    it("is refused instead of left unanswered", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        installScreenShare(() => "https://polaris.example");
        chooseShare("window:99:0", false);
        const callback = vi.fn();
        handler({ videoRequested: true, securityOrigin: "https://polaris.example", frame: null }, callback);
        await vi.advanceTimersByTimeAsync(9_000);
        expect(callback).toHaveBeenCalledWith(null);
        vi.useRealTimers();
    });
});
