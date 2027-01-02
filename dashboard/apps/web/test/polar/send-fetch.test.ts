// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const body = (words: string, before = "") =>
    JSON.stringify({
        threadId: "t1",
        messages: [
            { role: "assistant", parts: [{ type: "text", text: before }] },
            { role: "user", parts: [{ type: "text", text: words }] }
        ]
    });
const LONG = "x".repeat(50_000);

let asked: RequestInit[] = [];
let send: typeof fetch;

beforeEach(async () => {
    vi.resetModules();
    window.localStorage.clear();
    asked = [];
    // jsdom calls itself Apple, and Safari is the one this is not done on.
    vi.spyOn(window.navigator, "vendor", "get").mockReturnValue("Google Inc.");
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
        asked.push(init);
        return new Response("the answer");
    });
    send = (await import("@/lib/polar/send-fetch")).sendFetch;
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("a message sent as the tab closes", () => {
    it("goes on being sent, in a chat that already has an hour behind it", async () => {
        const answer = await send("/api/polar/chat", { body: body("hello", LONG) });
        expect(asked[0]!.keepalive).toBe(true);
        expect(await answer.text()).toBe("the answer");
    });

    it("leaves the browser's allowance to the next one once it is answered", async () => {
        const first = await send("/api/polar/chat", { body: body("one", LONG) });
        await send("/api/polar/chat", { body: body("two", LONG) });
        expect(asked[1]!.keepalive, "the first is still being answered").toBeUndefined();
        await first.text();
        await send("/api/polar/chat", { body: body("three", LONG) });
        expect(asked[2]!.keepalive).toBe(true);
    });

    it("is back in the chat's box when it was too long to go on by itself", async () => {
        let answer: (response: Response) => void = () => undefined;
        vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (answer = resolve)));
        const going = send("/api/polar/chat", { body: body("do not lose me", LONG + LONG) });
        window.dispatchEvent(new Event("pagehide"));
        expect(window.localStorage.getItem("polar.draft.chat:t1")).toContain("do not lose me");
        answer(new Response("late"));
        await going;
    });

    it("is not put back once Polaris has begun to answer", async () => {
        await send("/api/polar/chat", { body: body("heard", LONG + LONG) });
        window.dispatchEvent(new Event("pagehide"));
        expect(window.localStorage.length).toBe(0);
    });
});
