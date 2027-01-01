// @vitest-environment jsdom
/**
 * The window a survey is drawn in, run from the real file in a DOM: when it shows,
 * what it sends as each question is answered, and that nobody is asked twice.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const SOURCE = readFileSync(join(process.cwd(), "public", "analytics-survey.js"), "utf8");
const ID = "0192f0aa-0000-7000-8000-0000000000f1";

let sent: Record<string, unknown>[] = [];
const tracked = vi.fn();

const definition = (over: object = {}) => ({
    questions: [
        { id: "a", kind: "recommend", text: "Would you recommend us?", required: true },
        { id: "b", kind: "choices", text: "What do you use?", options: ["One", "Two"], required: false },
        { id: "c", kind: "text", text: "<b>Why?</b>", required: true }
    ],
    thanks: "",
    paths: [],
    when: { type: "seconds", value: 5 },
    sample: 100,
    side: "end",
    ...over
});

function start(over?: object, silenced = false): void {
    Object.assign(window, {
        polaris: { event: tracked },
        polarisRecorder: {
            key: "abcdefgh12",
            host: "https://polaris.example",
            silenced: () => silenced,
            privatePaths: ["/account"],
            options: { "data-surveys": [{ id: ID, name: "Launch", definition: definition(over) }] }
        }
    });
    new Function(SOURCE)();
}

const box = () => document.querySelector("body > div")?.shadowRoot?.querySelector(".box") ?? null;
const button = (name: string) =>
    [...(box()?.querySelectorAll("button") ?? [])].find((one) => (one.getAttribute("aria-label") ?? one.textContent) === name)!;

beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    localStorage.clear();
    document.body.innerHTML = "";
    window.history.replaceState(null, "", "/pricing");
    vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init: { body: string }) => {
            sent.push(JSON.parse(init.body) as Record<string, unknown>);
            return new Response(null, { status: 204 });
        })
    );
});
afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    tracked.mockReset();
});

it("shows after its seconds, sends each answer as it comes, and thanks", () => {
    start();
    vi.advanceTimersByTime(4000);
    expect(box()).toBeNull();
    vi.advanceTimersByTime(1500);
    expect(box()?.textContent).toContain("Would you recommend us?");
    expect(button("Next").disabled).toBe(true);
    button("9").click();
    button("Next").click();
    expect(sent.at(-1)).toMatchObject({ type: "answer", survey: ID, answers: { a: 9 }, done: false, url: "/pricing" });
    // Not required: it can be passed.
    button("Two").click();
    button("Next").click();
    // What was asked is text, never markup.
    expect(box()?.querySelector("b")).toBeNull();
    const field = box()!.querySelector("textarea")!;
    field.value = "Fast";
    field.dispatchEvent(new Event("input"));
    button("Send").click();
    expect(sent.at(-1)).toMatchObject({ answers: { a: 9, b: ["Two"], c: "Fast" }, done: true });
    expect(new Set(sent.filter((beat) => beat.type === "answer").map((beat) => beat.id)).size).toBe(1);
    expect(box()?.textContent).toContain("Thank you");
    expect(tracked).toHaveBeenCalledWith("survey", { survey: "Launch" });
    button("Close").click();
    expect(box()).toBeNull();
    expect(sent.filter((beat) => beat.type === "closed")).toEqual([]);
});

it("does not ask again whoever closed it", () => {
    start();
    vi.advanceTimersByTime(6000);
    button("Close").click();
    expect(sent.map((beat) => beat.type)).toEqual(["shown", "closed"]);
    start();
    vi.advanceTimersByTime(20_000);
    expect(box()).toBeNull();
});

it("waits for its page and stays off the private ones and the silenced visits", () => {
    start({ paths: ["/docs*"] });
    vi.advanceTimersByTime(10_000);
    expect(box()).toBeNull();
    window.history.replaceState(null, "", "/docs/start");
    vi.advanceTimersByTime(1500);
    expect(box()).not.toBeNull();
    document.body.innerHTML = "";
    window.history.replaceState(null, "", "/account/keys");
    start();
    start({}, true);
    vi.advanceTimersByTime(10_000);
    expect(box()).toBeNull();
});

it("shows when the page reports the event it waits for", () => {
    start({ when: { type: "event", value: "bought" } });
    document.dispatchEvent(new CustomEvent("polaris:event", { detail: "other" }));
    expect(box()).toBeNull();
    document.dispatchEvent(new CustomEvent("polaris:event", { detail: "bought" }));
    expect(box()).not.toBeNull();
});

it("is plain ASCII, for the pages that declare no encoding", () => {
    expect(SOURCE).toMatch(/^[\x00-\x7f]*$/);
});
