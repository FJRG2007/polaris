/**
 * In the desktop app, a source already picked that does not open is a failure
 * to say on screen - never a silent "canceled", never an endless wait
 * (BUG-0493).
 */

import { afterEach, describe, expect, it, vi } from "vitest";

let answer: () => Promise<MediaStream>;

vi.stubGlobal("window", {
    localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
});
vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia: () => answer() } });
vi.mock("@/lib/desktop-bridge", () => ({
    desktopBridge: () => ({ platform: "win32", shareSources: vi.fn(), chooseShare: async () => true })
}));
vi.mock("../../src/app/(app)/chat/desktop-share-picker", () => ({
    canPickDesktopShare: () => true,
    pickDesktopShare: async () => ({ kind: "source", id: "window:1:0", sound: false })
}));

const { openScreen } = await import("../../src/app/(app)/chat/call-media");

afterEach(() => vi.useRealTimers());

describe("a picked source in the desktop app", () => {
    it("fails when the app refuses it", async () => {
        answer = () => Promise.reject(Object.assign(new Error("refused"), { name: "NotAllowedError" }));
        await expect(openScreen({})).rejects.toMatchObject({ step: "capture" });
    });

    it("fails instead of waiting forever", async () => {
        vi.useFakeTimers();
        answer = () => new Promise<MediaStream>(() => undefined);
        const failed = expect(openScreen({})).rejects.toMatchObject({ step: "capture" });
        await vi.advanceTimersByTimeAsync(60_000);
        await failed;
    });
});
