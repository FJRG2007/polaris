// @vitest-environment jsdom
/**
 * An open menu closes on a press on the remote screen or its bar, although the
 * remote screen stops every press it takes from reaching the page.
 */

import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { useOutsidePressRelay } from "@polaris-app/remote-desktops/src/screens/outside-press";

/** The session's frame as `SessionScreen` wires it: the relay on its root. */
function Frame() {
    const frame = useRef<HTMLDivElement>(null);
    useOutsidePressRelay(frame);
    return (
        <div ref={frame}>
            <button id="trigger" aria-expanded="true" />
            <canvas
                id="screen"
                // What noVNC does with a press on the remote screen.
                ref={(node) =>
                    node?.addEventListener("pointerdown", (event) => event.stopPropagation())
                }
            />
        </div>
    );
}

function stage(menuOpen: boolean) {
    if (menuOpen) {
        const menu = document.createElement("div");
        menu.setAttribute("data-radix-popper-content-wrapper", "");
        document.body.append(menu);
    }
    render(<Frame />);
    const heard: EventTarget[] = [];
    document.addEventListener("pointerdown", (event) => heard.push(event.target!));
    return {
        screen: document.getElementById("screen")!,
        trigger: document.getElementById("trigger")!,
        heard
    };
}

const press = (target: Element) =>
    target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));

afterEach(() => {
    cleanup();
    document.body.innerHTML = "";
});

// BUG-0395: the app switcher, workspace and account menus stayed open over a
// remote session.
describe("a press on the remote screen", () => {
    it("reaches the document as a press outside the open menu", () => {
        const { screen, heard } = stage(true);
        press(screen);
        expect(heard).toEqual([document.body]);
    });

    it("relays nothing when no menu is open", () => {
        const { screen, heard } = stage(false);
        press(screen);
        expect(heard).toEqual([]);
    });

    it("leaves a press on an open menu's own trigger to that trigger", () => {
        const { trigger, heard } = stage(true);
        press(trigger);
        expect(heard).toEqual([trigger]);
    });
});
