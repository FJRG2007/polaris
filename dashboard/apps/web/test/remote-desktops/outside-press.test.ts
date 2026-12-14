// @vitest-environment jsdom
/**
 * An open menu closes on a press on the remote screen or its bar, although the
 * remote screen stops every press it takes from reaching the page.
 */

import { afterEach, describe, expect, it } from "vitest";
import { relayOutsidePress } from "@polaris-app/remote-desktops/src/screens/outside-press";

function stage(menuOpen: boolean) {
    document.body.innerHTML = `
        ${menuOpen ? '<div data-radix-popper-content-wrapper><div role="menu"></div></div>' : ""}
        <div id="frame"><button id="trigger" aria-expanded="true"></button><canvas id="screen"></canvas></div>`;
    const frame = document.getElementById("frame")!;
    const screen = document.getElementById("screen")!;
    // What noVNC does with a press on the remote screen.
    screen.addEventListener("pointerdown", (event) => event.stopPropagation());
    frame.addEventListener("pointerdown", (event) => relayOutsidePress(event as PointerEvent), { capture: true });
    const heard: EventTarget[] = [];
    document.addEventListener("pointerdown", (event) => heard.push(event.target!));
    return { screen, trigger: document.getElementById("trigger")!, heard };
}

const press = (target: Element) =>
    target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));

afterEach(() => {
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
