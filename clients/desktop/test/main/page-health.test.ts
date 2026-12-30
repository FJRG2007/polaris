/**
 * The main window's events, through to the recovery screen going up and coming
 * down. The window is a stand-in that emits what Electron emits.
 */

import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { watchPageHealth } from "@/main/page-health";
import { LOAD_TIMEOUT_MS } from "@/main/page-failure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const screen = vi.hoisted(() => ({ up: 0 }));

vi.mock("@/main/windows", () => ({
    attachRecoveryView: () => {
        screen.up += 1;
        return () => (screen.up -= 1);
    }
}));

const NAVIGATION = { isMainFrame: true, isSameDocument: false };

function open() {
    const contents = Object.assign(new EventEmitter(), {
        verdict: "ok",
        getURL: () => "https://polaris.example.com/",
        reload: vi.fn(),
        forcefullyCrashRenderer: vi.fn(),
        isCrashed: () => false,
        isLoadingMainFrame: () => false,
        executeJavaScript: () => Promise.resolve(contents.verdict)
    });
    const window = Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: () => false });
    const health = watchPageHealth(window as unknown as BrowserWindow, { changed: () => undefined, home: () => null });
    return { contents, health };
}

beforeEach(() => {
    screen.up = 0;
    vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("the Polaris window's page", () => {
    it("shows the screen for an error page, and takes it off once a reload draws", async () => {
        const { contents, health } = open();
        contents.verdict = "app-error";
        contents.emit("did-start-navigation", NAVIGATION);
        contents.emit("did-finish-load");
        await vi.advanceTimersByTimeAsync(1_000);
        expect(screen.up).toBe(1);

        health.reload();
        expect(contents.reload).toHaveBeenCalledOnce();
        contents.verdict = "ok";
        contents.emit("did-start-navigation", NAVIGATION);
        contents.emit("did-finish-load");
        await vi.advanceTimersByTimeAsync(1_000);
        expect(screen.up).toBe(0);
    });

    it("ends a hung renderer to reload it", async () => {
        const { contents, health } = open();
        contents.emit("unresponsive");
        expect(screen.up).toBe(1);
        health.reload();
        expect(contents.forcefullyCrashRenderer).toHaveBeenCalledOnce();
        contents.emit("render-process-gone", {}, { reason: "killed" });
        await vi.advanceTimersByTimeAsync(0);
        expect(contents.reload).toHaveBeenCalledOnce();
    });

    it("does not call a load that stopped without a document stuck", async () => {
        const { contents } = open();
        contents.emit("did-start-navigation", NAVIGATION);
        contents.emit("did-stop-loading");
        await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS * 2);
        expect(screen.up).toBe(0);
    });
});
