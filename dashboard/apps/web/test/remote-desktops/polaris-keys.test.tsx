// @vitest-environment jsdom
/**
 * Polaris's own keys during a remote session: Ctrl/Cmd+J and the search's keys
 * reach the shell instead of being swallowed by the session's client, while
 * every other key - the remote programs' own shortcuts included - stays the
 * session's. The two clients are stood in for by how they listen: the VNC
 * client on its canvas, stopping every key; the RDP client on the window,
 * sending while it has focus.
 */

import { useRef } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { matchShortcut } from "@polaris/ui";
import {
    isPolarisKey,
    usePolarisKeysOverSession
} from "@polaris-app/remote-desktops/src/screens/polaris-keys";
import type { CapturedKey } from "@polaris-app/remote-desktops/src/screens/keyboard-capture";

const palette = (event: Parameters<typeof matchShortcut>[0]) =>
    (event.ctrlKey && event.key.toLowerCase() === "k") || (event.altKey && event.code === "Space")
        ? "commandPalette"
        : null;

function Session({
    polar = true,
    release = () => undefined
}: {
    polar?: boolean;
    release?: (key: CapturedKey) => void;
}) {
    const frame = useRef<HTMLDivElement>(null);
    usePolarisKeysOverSession(frame, { polar, release, match: palette });
    return (
        <div ref={frame}>
            <canvas data-testid="vnc" tabIndex={0} />
            <div data-testid="rdp" tabIndex={0} />
        </div>
    );
}

function press(target: Element, init: KeyboardEventInit): KeyboardEvent {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
}

/** The shell's listeners: Polar's toggle and the search, on the window as they are. */
function shell() {
    const heard: string[] = [];
    const listener = (event: KeyboardEvent) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "j")
            heard.push("polar");
        else if (palette(event)) heard.push("search");
    };
    window.addEventListener("keydown", listener);
    return { heard, stop: () => window.removeEventListener("keydown", listener) };
}

afterEach(cleanup);

describe("Polaris's keys over a remote session", () => {
    it("knows Polar's toggle and the global shortcuts, and nothing else", () => {
        const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);
        expect(isPolarisKey(key({ key: "j", ctrlKey: true }), true, palette)).toBe(true);
        expect(isPolarisKey(key({ key: "j", metaKey: true }), true, palette)).toBe(true);
        expect(isPolarisKey(key({ key: "k", ctrlKey: true }), true, palette)).toBe(true);
        expect(isPolarisKey(key({ key: "j", ctrlKey: true, shiftKey: true }), true, palette)).toBe(
            false
        );
        expect(isPolarisKey(key({ key: "c", ctrlKey: true }), true, palette)).toBe(false);
        expect(isPolarisKey(key({ key: "j" }), true, palette)).toBe(false);
    });

    it("reads the search's keys from the shortcut table", () => {
        const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);
        expect(isPolarisKey(key({ key: " ", code: "Space", altKey: true }), false)).toBe(true);
        expect(isPolarisKey(key({ key: "x", code: "KeyX", ctrlKey: true }), false)).toBe(false);
    });

    it("hands Ctrl+J to Polar past a client that stops every key on its canvas", () => {
        const { getByTestId } = render(<Session />);
        const vnc = getByTestId("vnc");
        const sent: string[] = [];
        vnc.addEventListener("keydown", (event) => {
            sent.push(event.key);
            event.stopPropagation();
            event.preventDefault();
        });
        const listening = shell();
        vnc.focus();
        const original = press(vnc, { key: "j", code: "KeyJ", ctrlKey: true });
        press(vnc, { key: "k", code: "KeyK", ctrlKey: true });
        press(vnc, { key: "c", code: "KeyC", ctrlKey: true });
        listening.stop();
        expect(listening.heard).toEqual(["polar", "search"]);
        expect(sent).toEqual(["c"]);
        expect(original.defaultPrevented).toBe(true);
        expect(document.activeElement).not.toBe(vnc);
    });

    it("hands Alt+Space to the search past a client that sends whatever it has focus for", () => {
        const { getByTestId } = render(<Session />);
        const rdp = getByTestId("rdp");
        const sent: string[] = [];
        const client = vi.fn((event: KeyboardEvent) => {
            if (document.activeElement === rdp) sent.push(event.code);
        });
        const listening = shell();
        window.addEventListener("keydown", client);
        rdp.focus();
        press(rdp, { key: " ", code: "Space", altKey: true });
        rdp.focus();
        press(rdp, { key: "a", code: "KeyA" });
        window.removeEventListener("keydown", client);
        listening.stop();
        expect(listening.heard).toEqual(["search"]);
        expect(sent).toEqual(["KeyA"]);
    });

    it("leaves Ctrl+J to the remote computer for an account without Polar", () => {
        expect(
            isPolarisKey(new KeyboardEvent("keydown", { key: "j", ctrlKey: true }), false, palette)
        ).toBe(false);
        const { getByTestId } = render(<Session polar={false} />);
        const vnc = getByTestId("vnc");
        const sent: string[] = [];
        vnc.addEventListener("keydown", (event) => {
            sent.push(event.key);
            event.stopPropagation();
        });
        vnc.focus();
        const event = press(vnc, { key: "j", code: "KeyJ", ctrlKey: true });
        expect(sent).toEqual(["j"]);
        expect(event.defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(vnc);
    });

    it("releases the modifiers the remote computer heard pressed before letting go of it", () => {
        const released: CapturedKey[] = [];
        const { getByTestId } = render(<Session release={(key) => released.push(key)} />);
        const rdp = getByTestId("rdp");
        rdp.focus();
        press(rdp, { key: "Shift", code: "ShiftLeft", shiftKey: true });
        rdp.dispatchEvent(
            new KeyboardEvent("keyup", { key: "Shift", code: "ShiftLeft", bubbles: true })
        );
        press(rdp, { key: "Alt", code: "AltLeft", altKey: true });
        expect(released).toEqual([]);
        press(rdp, { key: " ", code: "Space", altKey: true });
        expect(released).toEqual([{ code: "AltLeft", down: false }]);
        rdp.focus();
        press(rdp, { key: " ", code: "Space", altKey: true });
        expect(released).toEqual([{ code: "AltLeft", down: false }]);
    });

    it("leaves a key pressed outside the session alone", () => {
        render(<Session />);
        const outside = document.createElement("input");
        document.body.appendChild(outside);
        const listening = shell();
        const event = press(outside, { key: "j", ctrlKey: true });
        listening.stop();
        outside.remove();
        expect(listening.heard).toEqual(["polar"]);
        expect(event.defaultPrevented).toBe(false);
    });
});
