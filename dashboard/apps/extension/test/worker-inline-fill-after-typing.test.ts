// @vitest-environment jsdom
/**
 * The inline script after somebody has typed by hand: nothing it has already
 * done on a box may leave autofill dead until a reload.
 *
 * Named `worker-` for the WXT plugin it needs, like the capture tests.
 */

import type { Request } from "../src/lib/messages";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const asked: Request[] = [];
const roots: ShadowRoot[] = [];

beforeAll(async () => {
    vi.useFakeTimers();
    HTMLElement.prototype.getBoundingClientRect = function (): DOMRect {
        return {
            x: 10,
            y: 10,
            top: 10,
            left: 10,
            width: 200,
            height: 30,
            right: 210,
            bottom: 40,
            toJSON: () => ({})
        } as DOMRect;
    };
    // The panels live in closed roots; kept here so what they say can be read.
    const attach = HTMLElement.prototype.attachShadow;
    HTMLElement.prototype.attachShadow = function (init: ShadowRootInit): ShadowRoot {
        const root = attach.call(this, init);
        roots.push(root);
        return root;
    };
    fakeBrowser.runtime.onMessage.addListener(((
        request: Request,
        _sender: unknown,
        reply: (answer: unknown) => void
    ) => {
        asked.push(request);
        if (request.kind === "blocked") reply({ ok: true, blocked: false, host: "example.com" });
        else if (request.kind === "itemsFor")
            reply({ ok: true, items: [{ id: "1", name: "Example", username: "ana@example.com" }] });
        else reply({ ok: false, error: "That login could not be filled." });
        return true;
    }) as never);
    document.body.innerHTML = `
        <form>
            <input type="email" name="email">
            <input type="password" name="pw">
            <button type="button">Next</button>
        </form>`;
    const { default: script } = await import("../src/entrypoints/autofill");
    void script.main?.();
    await settle();
});

afterAll(async () => {
    document.body.innerHTML = "";
    await vi.advanceTimersByTimeAsync(500);
    vi.useRealTimers();
});

async function settle(): Promise<void> {
    await vi.advanceTimersByTimeAsync(500);
}

const count = (kind: Request["kind"]): number => asked.filter((one) => one.kind === kind).length;

const box = (name: string): HTMLInputElement =>
    document.querySelector<HTMLInputElement>(`input[name=${name}]`)!;

function edit(field: HTMLInputElement, value: string, inputType: string): void {
    field.value = value;
    field.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType }));
}

describe("autofill after typing by hand", () => {
    it("offers the list again once the box typed in is emptied", async () => {
        const email = box("email");
        email.focus();
        // Typed before the list arrived, so nothing drops down over it.
        edit(email, "ana@", "insertText");
        await settle();
        expect(count("itemsFor")).toBe(1);

        edit(email, "", "deleteContentBackward");
        await settle();
        expect(count("itemsFor")).toBe(2);
    });

    it("says why a picked login was not filled", async () => {
        const row = roots
            .flatMap((root) => [...root.querySelectorAll("button")])
            .find((button) => button.textContent?.includes("Example"))!;
        row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
        await settle();
        expect(count("fill")).toBe(1);
        expect(roots.some((root) => root.textContent?.includes("could not be filled"))).toBe(true);
    });

    it("asks for the password step again after the form is pressed", async () => {
        const before = count("continueSignIn");
        expect(before).toBe(1);
        box("pw").setAttribute("class", "shown");
        await settle();
        expect(count("continueSignIn")).toBe(before);

        document
            .querySelector("button")!
            .dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
        box("pw").setAttribute("class", "revealed");
        await settle();
        expect(count("continueSignIn")).toBe(before + 1);
    });
});
