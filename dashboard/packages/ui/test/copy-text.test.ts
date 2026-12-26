// @vitest-environment jsdom

/**
 * The one clipboard write: a fetched value goes in as a promise during the tap
 * (what Safari on an iPhone requires), a page with no clipboard API copies
 * through a hidden textarea it removes at once, and a copy that fails says so
 * and hands the value to the copy-it-by-hand dialog.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText, onManualCopy, writeClipboardText, WRITE_TIMEOUT_MS } from "../src/lib/clipboard";

class FakeClipboardItem {
    constructor(readonly items: Record<string, Promise<Blob> | Blob>) {}
}

function setClipboard(clipboard: Partial<Clipboard> | undefined) {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
}

function setExecCommand(result: boolean | (() => boolean)) {
    const run = vi.fn(typeof result === "function" ? result : () => result);
    Object.defineProperty(document, "execCommand", { configurable: true, value: run });
    return run;
}

afterEach(() => {
    setClipboard(undefined);
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
});

describe("copyText", () => {
    it("starts the write during the tap when the value is still a promise", async () => {
        vi.stubGlobal("ClipboardItem", FakeClipboardItem);
        const write = vi.fn((_items: FakeClipboardItem[]) => Promise.resolve());
        const writeText = vi.fn(() => Promise.resolve());
        setClipboard({ write, writeText } as unknown as Clipboard);
        let resolve!: (text: string) => void;
        const pending = new Promise<string>((done) => (resolve = done));

        const copied = copyText(pending);
        // Synchronous: nothing has been awaited yet, the gesture is still live.
        expect(write).toHaveBeenCalledTimes(1);
        resolve("invite-link");
        await expect(copied).resolves.toBe(true);

        const blob = await write.mock.calls[0]![0][0]!.items["text/plain"];
        await expect((blob as Blob).text()).resolves.toBe("invite-link");
        expect(writeText).not.toHaveBeenCalled();
    });

    it("writes a plain value with writeText where there is no ClipboardItem", async () => {
        const writeText = vi.fn(() => Promise.resolve());
        setClipboard({ writeText } as unknown as Clipboard);
        await expect(copyText("secret")).resolves.toBe(true);
        expect(writeText).toHaveBeenCalledWith("secret");
    });

    it("writes a plain value as a ClipboardItem during the tap, the write that works on an iPhone", async () => {
        vi.stubGlobal("ClipboardItem", FakeClipboardItem);
        const write = vi.fn((_items: FakeClipboardItem[]) => Promise.resolve());
        const writeText = vi.fn(() => Promise.resolve());
        setClipboard({ write, writeText } as unknown as Clipboard);

        const copied = copyText("secret");
        // Started before anything was awaited, so it is still inside the tap.
        expect(write).toHaveBeenCalledTimes(1);
        await expect(copied).resolves.toBe(true);
        expect(writeText).not.toHaveBeenCalled();
        const blob = await write.mock.calls[0]![0][0]!.items["text/plain"];
        await expect((blob as Blob).text()).resolves.toBe("secret");
    });

    it("falls back to writeText when the ClipboardItem write of a plain value is refused", async () => {
        vi.stubGlobal("ClipboardItem", FakeClipboardItem);
        const write = vi.fn(() => Promise.reject(new Error("NotAllowedError")));
        const writeText = vi.fn(() => Promise.resolve());
        setClipboard({ write, writeText } as unknown as Clipboard);
        await expect(copyText("secret")).resolves.toBe(true);
        expect(writeText).toHaveBeenCalledWith("secret");
    });

    it("copies through a hidden textarea it removes when there is no clipboard API", async () => {
        setClipboard(undefined);
        let selected = "";
        const exec = setExecCommand(() => {
            const field = document.querySelector("textarea");
            selected = field?.value ?? "";
            return true;
        });

        await expect(copyText("vault-password")).resolves.toBe(true);
        expect(exec).toHaveBeenCalledWith("copy");
        expect(selected).toBe("vault-password");
        expect(document.querySelector("textarea")).toBeNull();
        expect(document.body.innerHTML).not.toContain("vault-password");
    });

    it("copies from inside an open dialog whose focus trap pulls focus back", async () => {
        setClipboard(undefined);
        const dialog = document.createElement("div");
        dialog.setAttribute("role", "dialog");
        const button = document.createElement("button");
        dialog.appendChild(button);
        document.body.appendChild(dialog);
        button.focus();
        // What a modal focus trap does: focus outside the dialog goes straight back.
        const trap = (event: FocusEvent) => {
            if (!dialog.contains(event.target as Node)) button.focus();
        };
        document.addEventListener("focusin", trap);
        let selected = "";
        setExecCommand(() => {
            const field = document.activeElement;
            selected = field instanceof HTMLTextAreaElement ? field.value : "";
            return true;
        });
        try {
            await expect(copyText("http://pos.example.test:3000")).resolves.toBe(true);
            expect(selected).toBe("http://pos.example.test:3000");
            expect(document.querySelector("textarea")).toBeNull();
            expect(document.activeElement).toBe(button);
        } finally {
            document.removeEventListener("focusin", trap);
        }
    });

    it("claims no copy when focus never reaches the hidden textarea", async () => {
        setClipboard(undefined);
        const outside = document.createElement("button");
        document.body.appendChild(outside);
        const steal = () => outside.focus();
        document.addEventListener("focusin", steal);
        const exec = setExecCommand(true);
        const unsubscribe = onManualCopy(() => undefined);
        try {
            await expect(copyText("value")).resolves.toBe(false);
            expect(exec).not.toHaveBeenCalled();
        } finally {
            unsubscribe();
            document.removeEventListener("focusin", steal);
        }
    });

    it("falls back to the textarea when writeText is refused", async () => {
        setClipboard({ writeText: () => Promise.reject(new DOMException("no", "NotAllowedError")) } as unknown as Clipboard);
        setExecCommand(true);
        await expect(copyText("value")).resolves.toBe(true);
    });

    it("tries the host clipboard before giving up", async () => {
        setClipboard(undefined);
        setExecCommand(false);
        const fallback = vi.fn(() => true);
        await expect(copyText("value", { fallback })).resolves.toBe(true);
        expect(fallback).toHaveBeenCalledWith("value");
    });

    it("reports a failure and hands the value to the manual-copy dialog", async () => {
        setClipboard({ writeText: () => Promise.reject(new Error("refused")) } as unknown as Clipboard);
        setExecCommand(false);
        const listener = vi.fn();
        const stop = onManualCopy(listener);
        try {
            await expect(copyText("token")).resolves.toBe(false);
            expect(listener).toHaveBeenCalledWith("token");

            listener.mockClear();
            await expect(copyText("token", { silent: true })).resolves.toBe(false);
            expect(listener).not.toHaveBeenCalled();
        } finally {
            stop();
        }
        expect(document.querySelector("textarea")).toBeNull();
    });

    it("falls back when the promise write is refused, and fails on a rejected value", async () => {
        vi.stubGlobal("ClipboardItem", FakeClipboardItem);
        const writeText = vi.fn(() => Promise.resolve());
        setClipboard({ write: () => Promise.reject(new Error("no")), writeText } as unknown as Clipboard);
        await expect(copyText(Promise.resolve("late"))).resolves.toBe(true);
        expect(writeText).toHaveBeenCalledWith("late");

        setExecCommand(false);
        await expect(copyText(Promise.reject(new Error("fetch failed")), { silent: true })).resolves.toBe(false);
    });
});

describe("writeClipboardText", () => {
    it("resolves on a copy and rejects when nothing was copied", async () => {
        setClipboard({ writeText: () => Promise.resolve() } as unknown as Clipboard);
        await expect(writeClipboardText("ok")).resolves.toBeUndefined();

        setClipboard(undefined);
        setExecCommand(false);
        await expect(writeClipboardText("no", { silent: true })).rejects.toThrow();
    });
});

describe("a write the browser never answers", () => {
    afterEach(() => vi.useRealTimers());

    const never = () => new Promise<void>(() => undefined);

    it("hands the value to the copy-by-hand dialog instead of doing nothing", async () => {
        vi.useFakeTimers();
        setClipboard({ writeText: vi.fn(never) } as unknown as Clipboard);
        setExecCommand(false);
        const manual = vi.fn();
        const off = onManualCopy(manual);

        const copied = copyText("secret");
        await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);

        await expect(copied).resolves.toBe(false);
        expect(manual).toHaveBeenCalledWith("secret");
        off();

        // The next tap copies while it is still a tap, without waiting again.
        setExecCommand(true);
        await expect(copyText("secret")).resolves.toBe(true);
    });

    it("does not count the wait for a fetched value against the write", async () => {
        vi.useFakeTimers();
        vi.stubGlobal("ClipboardItem", FakeClipboardItem);
        let answer!: () => void;
        const write = vi.fn(() => new Promise<void>((done) => (answer = done)));
        setClipboard({ write } as unknown as Clipboard);
        let resolve!: (text: string) => void;
        const copied = copyText(new Promise<string>((done) => (resolve = done)));

        await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS * 3);
        resolve("invite-link");
        await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS - 1);
        answer();

        await expect(copied).resolves.toBe(true);
    });
});
