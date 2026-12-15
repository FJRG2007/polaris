import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
    BrowserWindow: class {},
    ipcMain: { handle: vi.fn() },
    screen: { getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }], dipToScreenRect: (_: unknown, rect: unknown) => rect },
    globalShortcut: {}
}));
vi.mock("@/main/screen-share", () => ({ sharedSource: () => ({ id: "screen:1:0", displayId: "1" }), hideFromSharing: vi.fn() }));
vi.mock("@/main/call-hotkeys", () => ({ holdGlobalKey: () => null }));
vi.mock("@/main/window-track", () => ({ spawnPowerShell: vi.fn() }));

import { startControl } from "@/main/remote-control";

describe("starting control of this computer", () => {
    it("refuses when the stop key cannot be held, before anything is typed", () => {
        const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
        Object.defineProperty(process, "platform", { value: "win32" });
        try {
            const spawn = vi.fn();
            const text = { title: "Somebody is controlling your computer", stop: "Stop", hotkey: "or press {keys}" };
            expect(startControl({} as never, text, spawn)).toBe(false);
            expect(spawn).not.toHaveBeenCalled();
        } finally {
            Object.defineProperty(process, "platform", platform);
        }
    });
});
