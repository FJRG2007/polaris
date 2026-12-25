import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: class {}, ipcMain: { handle: vi.fn() }, screen: {}, globalShortcut: {} }));

import { INPUT_HELPER_SOURCE, inputHelperScript } from "@/main/remote-control";
import {
    HeldInput,
    helperLine,
    indicatorHtml,
    parseControlBatch,
    parseControlInput,
    parseControlStart,
    SCAN_CODES
} from "@/shared/remote-control";

const screen = { x: -1920, y: 0, width: 1920, height: 1080 };

describe("control of this computer from a call", () => {
    it("takes only well-formed input from a page", () => {
        expect(parseControlInput({ t: "move", x: 0.5, y: 1 })).toEqual({ t: "move", x: 0.5, y: 1 });
        expect(parseControlInput({ t: "key", code: "KeyA", down: true })).toEqual({ t: "key", code: "KeyA", down: true });
        for (const bad of [
            null,
            "move",
            { t: "move", x: 1.5, y: 0 },
            { t: "move", x: Number.NaN, y: 0 },
            { t: "button", b: 3, down: true },
            { t: "wheel", dx: 0, dy: 0 },
            { t: "wheel", dx: 0, dy: 500 },
            { t: "key", code: "toString", down: true },
            { t: "key", code: "KeyA" },
            { t: "type", text: "rm -rf" }
        ])
            expect(parseControlInput(bad)).toBeNull();
        expect(parseControlBatch([{ t: "move", x: 0, y: 0 }, { t: "nope" }])).toBeNull();
        expect(parseControlBatch(Array.from({ length: 65 }, () => ({ t: "move", x: 0, y: 0 })))).toBeNull();
        expect(parseControlBatch([])).toBeNull();
        expect(
            parseControlBatch([
                { t: "key", code: "ControlLeft", down: false },
                { t: "key", code: "Pause", down: true },
                { t: "button", b: 0, down: false }
            ])
        ).toEqual([
            { t: "key", code: "ControlLeft", down: false },
            { t: "button", b: 0, down: false }
        ]);
        expect(parseControlBatch([{ t: "key", code: "toString()", down: true }])).toBeNull();
    });

    it("lands the pointer on the shared screen only, and types keys by their place", () => {
        expect(helperLine({ t: "move", x: 0, y: 0 }, screen)).toBe("m -1920 0");
        expect(helperLine({ t: "move", x: 1, y: 1 }, screen)).toBe("m -1 1079");
        expect(helperLine({ t: "button", b: 2, down: false }, screen)).toBe("b 2 u");
        expect(helperLine({ t: "wheel", dx: 0, dy: 2 }, screen)).toBe("w -240 0");
        expect(helperLine({ t: "key", code: "KeyQ", down: true }, screen)).toBe("k 16 0 d");
        expect(helperLine({ t: "key", code: "ArrowLeft", down: false }, screen)).toBe("k 75 1 u");
        expect(Object.keys(SCAN_CODES)).toContain("MetaLeft");
    });

    it("lets go of whatever the controller still held when control ends", () => {
        const held = new HeldInput();
        held.note({ t: "key", code: "ControlLeft", down: true });
        held.note({ t: "key", code: "KeyC", down: true });
        held.note({ t: "key", code: "KeyC", down: false });
        held.note({ t: "button", b: 0, down: true });
        expect(held.release()).toEqual([
            { t: "key", code: "ControlLeft", down: false },
            { t: "button", b: 0, down: false }
        ]);
        expect(held.release()).toEqual([]);
    });

    it("draws the indicator as escaped text with no script, and checks what the page sends for it", () => {
        const text = parseControlStart({ title: "<img src=x> is controlling your computer", stop: "Stop", hotkey: "or press {keys}" });
        expect(text).not.toBeNull();
        const html = indicatorHtml(text!, "Ctrl+Alt+End");
        expect(html).toContain("&lt;img src=x&gt;");
        expect(html).not.toContain("<img");
        expect(html).not.toContain("<script");
        expect(html).toContain("default-src 'none'");
        expect(html).toContain("or press Ctrl+Alt+End");
        expect(indicatorHtml(text!, null)).not.toContain("press");
        expect(parseControlStart({ title: "a\nb", stop: "Stop", hotkey: "x" })).toBeNull();
        expect(parseControlStart({ title: "x".repeat(201), stop: "Stop", hotkey: "x" })).toBeNull();
    });

    it("embeds an input helper with no single quote, run with no argument", () => {
        expect(INPUT_HELPER_SOURCE.includes("'")).toBe(false);
        expect(inputHelperScript()).toMatch(/::Run\(\)$/);
        expect(INPUT_HELPER_SOURCE).toContain("SendInput(");
        expect(INPUT_HELPER_SOURCE).toContain("SetProcessDpiAwarenessContext(new IntPtr(-4))");
    });
});
