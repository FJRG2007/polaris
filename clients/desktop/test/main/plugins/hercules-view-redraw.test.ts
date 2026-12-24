/**
 * BUG-0375: the Stream 100 view rebuilt its program panel every 2.5 s whether
 * or not anything changed, so the chips flickered and one being dragged was
 * replaced under the pointer. The view runs here against a small fake DOM that
 * counts how often the running list is rebuilt.
 */

import vm from "node:vm";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const folder = new URL("../../../../device-plugins/hercules-stream100/any/view/", import.meta.url);

class FakeElement {
    children: FakeElement[] = [];
    rebuilt = 0;
    textContent = "";
    hidden = false;
    title = "";
    className = "";
    style: Record<string, string> = {};
    dataset: Record<string, string> = {};
    listeners: Record<string, ((event: unknown) => void)[]> = {};
    classList = { add() {}, remove() {} };
    append(...nodes: FakeElement[]) { this.children.push(...nodes); }
    replaceChildren(...nodes: FakeElement[]) { this.rebuilt++; this.children = nodes; }
    setAttribute() {}
    addEventListener(name: string, listener: (event: unknown) => void) { (this.listeners[name] ??= []).push(listener); }
    contains() { return false; }
    getBoundingClientRect() { return { height: 300 }; }
}

function loadView(answers: () => unknown) {
    const elements = new Map<string, FakeElement>();
    const posted: { type: string; id?: number; method?: string; height?: number }[] = [];
    const windowListeners: ((event: { source: unknown; data: unknown }) => void)[] = [];
    const ticks: (() => void)[] = [];
    const parent = {
        postMessage(message: { type: string; id?: number; method?: string; height?: number }) {
            posted.push(message);
            if (message.type !== "call") return;
            const value = message.method === "programs.look" ? answers() : null;
            queueMicrotask(() => windowListeners.forEach((listener) => listener({ source: parent, data: { type: "reply", id: message.id, ok: true, value } })));
        }
    };
    const document = {
        visibilityState: "visible",
        documentElement: new FakeElement(),
        getElementById(id: string) {
            if (!elements.has(id)) elements.set(id, new FakeElement());
            return elements.get(id)!;
        },
        createElement: () => new FakeElement()
    };
    const context = vm.createContext({
        document,
        window: { parent, addEventListener: (_: string, listener: (event: { source: unknown; data: unknown }) => void) => windowListeners.push(listener) },
        setInterval: (tick: () => void) => ticks.push(tick),
        ResizeObserver: class { observe() {} },
        queueMicrotask,
        console
    });
    context.globalThis = context;
    for (const file of ["programs.js", "view.js"]) vm.runInContext(readFileSync(new URL(file, folder), "utf8"), context, { filename: file });
    const settle = () => new Promise((done) => setTimeout(done, 0));
    return { running: () => elements.get("programs-running")!, resizes: () => posted.filter((message) => message.type === "resize").length, tick: async () => { ticks.forEach((tick) => tick()); await settle(); }, settle };
}

describe("the Stream 100 view's program panel", () => {
    it("is not rebuilt while the running programs stay the same", async () => {
        const view = loadView(() => [{ name: "Spotify", playing: true, category: "music" }]);
        await view.settle();
        const first = view.running().rebuilt;
        const resizes = view.resizes();
        for (let index = 0; index < 5; index++) await view.tick();
        expect(view.running().rebuilt).toBe(first);
        expect(view.resizes()).toBe(resizes);
    });

    it("is rebuilt when a program starts or stops playing", async () => {
        let playing = false;
        const view = loadView(() => [{ name: "Spotify", playing, category: "music" }]);
        await view.settle();
        const first = view.running().rebuilt;
        playing = true;
        await view.tick();
        expect(view.running().rebuilt).toBe(first + 1);
    });
});
