/**
 * BUG-0392: a provider's sign-in, shown in the window during a round trip the
 * Polaris started, had no way back - the only way out was to quit the app. Its
 * page now gets a button back to the screen the trip left from.
 */

import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { TRIP_BACK_ID, tripBackScript } from "@/shared/title-bar";
import { tripHome } from "@/main/navigation";

const ORIGIN = "https://polaris.example";

interface FakeElement {
    id: string;
    type: string;
    title: string;
    textContent: string;
    style: { cssText: string };
    children: FakeElement[];
    listeners: Record<string, () => void>;
    attachShadow: (init: { mode: string }) => { append: (child: FakeElement) => void };
    addEventListener: (name: string, run: () => void) => void;
}

/** A page as far as the script touches it: create, find by id, append. */
function page() {
    const appended: FakeElement[] = [];
    const visited: string[] = [];
    const element = (): FakeElement => {
        const self: FakeElement = {
            id: "",
            type: "",
            title: "",
            textContent: "",
            style: { cssText: "" },
            children: [],
            listeners: {},
            attachShadow: () => ({ append: (child) => self.children.push(child) }),
            addEventListener: (name, run) => {
                self.listeners[name] = run;
            }
        };
        return self;
    };
    const document = {
        createElement: element,
        getElementById: (id: string) => appended.find((node) => node.id === id) ?? null,
        documentElement: { append: (node: FakeElement) => appended.push(node) }
    };
    const window = { location: { assign: (url: string) => visited.push(url) } };
    return { context: { document, window }, appended, visited };
}

describe("the way back from a provider's page", () => {
    it("draws one button that goes back to the screen the trip left from", () => {
        const { context, appended, visited } = page();
        const script = tripBackScript(`${ORIGIN}/calendar?view=week`, true, "Alt+Left");
        runInNewContext(script, context);
        runInNewContext(script, context);
        expect(appended).toHaveLength(1);
        expect(appended[0]!.id).toBe(TRIP_BACK_ID);
        const button = appended[0]!.children[0]!;
        expect(button.textContent).toBe("Back to Polaris");
        expect(button.title).toContain("Alt+Left");
        button.listeners.click!();
        expect(visited).toEqual([`${ORIGIN}/calendar?view=week`]);
    });

    it("sits in the window buttons' band, or in a corner when there is none", () => {
        expect(tripBackScript(`${ORIGIN}/`, true, "Alt+Left")).toContain("titlebar-area-height");
        expect(tripBackScript(`${ORIGIN}/`, false, "Cmd+[")).toContain("bottom:16px");
    });

    it("keeps an address with quotes a string, and refuses one that is not a web address", () => {
        const { context, visited, appended } = page();
        runInNewContext(tripBackScript(`${ORIGIN}/a?q=");alert(1);("`, false, "Alt+Left"), context);
        appended[0]!.children[0]!.listeners.click!();
        expect(visited[0]).toBe(new URL(`${ORIGIN}/a?q=");alert(1);("`).href);
        expect(() => tripBackScript("javascript:alert(1)", false, "Alt+Left")).toThrow();
    });

    it("goes to the dashboard screen seen last, else to the Polaris's home", () => {
        expect(tripHome(`${ORIGIN}/calendar`, ORIGIN)).toBe(`${ORIGIN}/calendar`);
        expect(tripHome(null, ORIGIN)).toBe(`${ORIGIN}/`);
        expect(tripHome("https://other.example/calendar", ORIGIN)).toBe(`${ORIGIN}/`);
        expect(tripHome(`${ORIGIN}/api/connections/google/link`, ORIGIN)).toBe(`${ORIGIN}/`);
    });
});
