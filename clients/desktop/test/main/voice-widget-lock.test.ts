/**
 * The voice widget never shows up in the taskbar, locked or unlocked. On
 * Windows Electron's setFocusable(true) also turns skipTaskbar off, which put
 * "Voice - Polaris" in the taskbar every time the widget was unlocked.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ nativeImage: {}, screen: { on: vi.fn(), getAllDisplays: () => [], getPrimaryDisplay: () => ({}) } }));
vi.mock("@/main/settings", () => ({}));
vi.mock("@/main/windows", () => ({ openVoiceWidgetWindow: vi.fn() }));
vi.mock("@/main/call-hotkeys", () => ({ holdGlobalKey: vi.fn() }));

const { setLock } = await import("@/main/voice-widget");

function fakeWindow() {
    const calls: string[] = [];
    return {
        calls,
        setFocusable: (on: boolean) => calls.push(`focusable:${on}`, `skipTaskbar:${!on}`),
        setSkipTaskbar: (on: boolean) => calls.push(`skipTaskbar:${on}`),
        setIgnoreMouseEvents: (on: boolean) => calls.push(`ignore:${on}`)
    };
}

describe("voice widget lock", () => {
    it.each([true, false])("stays out of the taskbar when unlocked is %s", (unlocked) => {
        const window = fakeWindow();
        setLock(window, unlocked);
        const taskbar = window.calls.filter((call) => call.startsWith("skipTaskbar:"));
        expect(taskbar.at(-1)).toBe("skipTaskbar:true");
        expect(window.calls).toContain(`focusable:${unlocked}`);
        expect(window.calls).toContain(`ignore:${!unlocked}`);
    });
});
