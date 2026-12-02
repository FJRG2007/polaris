// @vitest-environment jsdom
/**
 * The inline script capturing a sign-in shaped like brand.example's, against a stand-in
 * worker that records what the page handed over.
 *
 * Reported there: the login offered for saving had a password cut in the middle
 * and no username. These are the page shapes that produce exactly that - a
 * request the page sends while the password is still being typed, a "show
 * password" eye that turns or swaps the box, a "Next" pressed with the password
 * box already in the page, and a password page that keeps the email only in a
 * hidden box.
 *
 * Named `worker-` for the WXT plugin it needs (the script imports `#imports`).
 */

import type { Request } from "../src/lib/messages";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const asked: Request[] = [];

/** The resource-timing callback the script registered, to play a request into. */
let timing: ((list: { getEntries: () => unknown[] }) => void) | null = null;

beforeAll(async () => {
    vi.useFakeTimers();
    // jsdom has no resource timing: a stand-in that hands the callback to the test.
    vi.stubGlobal(
        "PerformanceObserver",
        class {
            constructor(callback: (list: { getEntries: () => unknown[] }) => void) {
                timing = callback;
            }
            observe(): void {}
            disconnect(): void {}
        }
    );
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
        const hidden = this.closest("[hidden]") !== null;
        const size = hidden ? 0 : 1;
        return {
            x: 10,
            y: 10,
            top: 10,
            left: 10,
            width: 200 * size,
            height: 30 * size,
            right: 10 + 200 * size,
            bottom: 10 + 30 * size,
            toJSON: () => ({})
        } as DOMRect;
    };
    fakeBrowser.runtime.onMessage.addListener(((
        request: Request,
        _sender: unknown,
        reply: (answer: unknown) => void
    ) => {
        asked.push(request);
        if (request.kind === "blocked")
            reply({ ok: true, blocked: false, host: "www.brand.example" });
        else if (request.kind === "captured")
            reply({ ok: true, offer: { kind: "none", name: null, username: null } });
        else reply({ ok: false, error: "nothing" });
        return true;
    }) as never);
    document.body.innerHTML = "<main></main>";
    const { default: script } = await import("../src/entrypoints/autofill");
    void script.main?.();
    await settle();
});

afterEach(async () => {
    asked.length = 0;
    // Past the wait any press in a test opened, so none carries into the next.
    await vi.advanceTimersByTimeAsync(11_000);
});

afterAll(async () => {
    document.body.innerHTML = "";
    await vi.advanceTimersByTimeAsync(500);
    vi.useRealTimers();
});

/** Let the script's timers and promises run: the look after a change is taken
 *  400 ms after it. */
async function settle(): Promise<void> {
    await vi.advanceTimersByTimeAsync(500);
}

/** Type a value the way a person does: one key at a time, an input event each. */
function typeKeys(box: HTMLInputElement, value: string, from = ""): void {
    for (let end = from.length + 1; end <= value.length; end += 1) {
        box.value = value.slice(0, end);
        box.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    }
}

function press(element: Element): void {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
}

/** A request the page sent by script to its own origin, just now, answered 200. */
function pageRequest(): void {
    timing?.({
        getEntries: () => [
            {
                initiatorType: "fetch",
                name: `${location.origin}/api/validate`,
                startTime: Date.now() - performance.timeOrigin,
                responseStatus: 200
            }
        ]
    });
}

function captured(): Extract<Request, { kind: "captured" }>[] {
    return asked.filter(
        (request): request is Extract<Request, { kind: "captured" }> => request.kind === "captured"
    );
}

const ANA = "ana@example.com";
const SECRET = "Correct-Horse-Battery-9";

describe("a password typed on a page that keeps talking to its server", () => {
    it("is never handed over cut short by a request sent while it is typed", async () => {
        document.body.innerHTML = `
            <div id="app"><div class="card">
                <input type="email" name="email" autocomplete="username">
                <div class="step-two" hidden>
                    <input type="password" name="password" autocomplete="current-password">
                </div>
                <div><span class="next" role="button" tabindex="0">Next</span></div>
            </div></div>`;
        await settle();
        typeKeys(document.querySelector<HTMLInputElement>("input[name=email]")!, ANA);
        press(document.querySelector(".next")!);
        document.querySelector(".step-two")!.removeAttribute("hidden");
        await settle();

        const password = document.querySelector<HTMLInputElement>("input[name=password]")!;
        typeKeys(password, SECRET.slice(0, 10));
        // An analytics or validation call answering while the rest is typed.
        pageRequest();
        await settle();
        typeKeys(password, SECRET, SECRET.slice(0, 10));
        pageRequest();
        // The page then signs in with a full navigation.
        window.dispatchEvent(new Event("pagehide"));
        await settle();

        const passwords = captured().map((request) => request.password);
        expect(passwords.filter((value) => value !== "" && value !== SECRET)).toEqual([]);
        expect(passwords).toContain(SECRET);
    });
});

describe("a password box with a show-password eye", () => {
    it("is read whole when the eye turns it into a text box", async () => {
        document.body.innerHTML = `
            <form id="signin">
                <input type="email" name="email" autocomplete="username">
                <input type="password" name="pw" id="pw">
                <button type="button" class="eye" aria-label="Show password"></button>
                <button type="submit">Sign in</button>
            </form>`;
        await settle();
        typeKeys(
            document.querySelector<HTMLInputElement>("input[name=email]")!,
            "luis@example.com"
        );
        const box = document.querySelector<HTMLInputElement>("#pw")!;
        typeKeys(box, "Tr0ub4dor");
        box.type = "text";
        await settle();
        typeKeys(box, "Tr0ub4dor&3-long", "Tr0ub4dor");
        document
            .querySelector("form")!
            .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        await settle();
        expect(captured()).toContainEqual({
            kind: "captured",
            username: "luis@example.com",
            password: "Tr0ub4dor&3-long",
            newAccount: false
        });
    });

    it("is read whole when the eye swaps the box for a new one", async () => {
        document.body.innerHTML = `
            <form id="signin">
                <input type="text" name="user" autocomplete="username">
                <span class="slot"><input type="password" name="secret" id="secret"></span>
                <button type="submit">Sign in</button>
            </form>`;
        await settle();
        typeKeys(document.querySelector<HTMLInputElement>("input[name=user]")!, "marta");
        typeKeys(document.querySelector<HTMLInputElement>("#secret")!, "half-of-it");
        // The eye renders a text box in its place, carrying what was typed.
        const shown = document.createElement("input");
        shown.type = "text";
        shown.name = "secret";
        shown.id = "secret";
        shown.value = "half-of-it";
        document.querySelector(".slot")!.replaceChildren(shown);
        typeKeys(shown, "half-of-it-and-the-rest", "half-of-it");
        press(document.querySelector("button[type=submit]")!);
        await settle();
        expect(captured().map((request) => request.password)).toContain("half-of-it-and-the-rest");
        expect(captured().map((request) => request.password)).not.toContain("half-of-it");
    });
});

describe("a sign-in that asks for the email first", () => {
    it("hands the email over when Next is pressed with the password box still empty", async () => {
        document.body.innerHTML = `
            <form>
                <input type="email" name="loginId" autocomplete="username">
                <input type="password" name="password">
                <button type="submit">Next</button>
            </form>`;
        await settle();
        typeKeys(document.querySelector<HTMLInputElement>("input[name=loginId]")!, ANA);
        press(document.querySelector("button")!);
        await settle();
        expect(captured()).toContainEqual({ kind: "captured", username: ANA, password: "" });
    });

    it("reads the email the password page keeps in a hidden box", async () => {
        document.body.innerHTML = `
            <form>
                <p>Signing in as ana@example.com</p>
                <input type="hidden" name="csrf_login_token" value="a1b2c3d4e5f6">
                <input type="hidden" name="email" value="${ANA}">
                <input type="password" name="password" autocomplete="current-password">
                <button type="submit">Sign in</button>
            </form>`;
        await settle();
        typeKeys(document.querySelector<HTMLInputElement>("input[name=password]")!, SECRET);
        press(document.querySelector("button")!);
        await settle();
        expect(captured()).toContainEqual({
            kind: "captured",
            username: ANA,
            password: SECRET,
            newAccount: false
        });
    });

    it("reads the email shown in a read-only box on the password page", async () => {
        document.body.innerHTML = `
            <form>
                <input type="email" name="shownEmail" readonly value="pablo@example.com">
                <input type="password" name="password" autocomplete="current-password">
                <button type="submit">Sign in</button>
            </form>`;
        await settle();
        typeKeys(
            document.querySelector<HTMLInputElement>("input[name=password]")!,
            "pablo-pass-77"
        );
        press(document.querySelector("button")!);
        await settle();
        expect(captured()).toContainEqual({
            kind: "captured",
            username: "pablo@example.com",
            password: "pablo-pass-77",
            newAccount: false
        });
    });
});
