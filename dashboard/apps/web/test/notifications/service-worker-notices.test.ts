/**
 * The service worker's side of a notice with buttons: the real `public/sw.js`,
 * run against a stand-in for the worker's globals.
 *
 * What is pinned: a press on "Mark as read" makes the request the page put on
 * the notice, with nobody's tab needed, and only a request to this Polaris's own
 * API; a press on the notice itself brings an open window forward and tells it
 * where to go, or opens one when there is none.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const SOURCE = readFileSync(join(__dirname, "../../public/sw.js"), "utf8");

function worker(
    windows: { focused: boolean; told: unknown[] }[],
    reply: () => Response = () => new Response(null, { status: 204 })
) {
    const listeners = new Map<string, (event: unknown) => void>();
    const fetched: { url: string; init: RequestInit }[] = [];
    const opened: string[] = [];
    const focused: number[] = [];
    const shown: { title: string; options: Record<string, unknown> }[] = [];
    const self: Record<string, any> = {
        addEventListener: (name: string, handler: (event: unknown) => void) =>
            listeners.set(name, handler),
        clients: {
            matchAll: async () =>
                windows.map((one, index) => ({
                    focused: one.focused,
                    focus: async () => {
                        focused.push(index);
                        return undefined;
                    },
                    postMessage: (message: unknown) => one.told.push(message)
                })),
            openWindow: async (href: string) => {
                opened.push(href);
            },
            claim: async () => undefined
        },
        registration: {
            showNotification: async (title: string, options: Record<string, unknown>) => {
                shown.push({ title, options });
            }
        },
        skipWaiting: async () => undefined
    };
    runInNewContext(SOURCE, {
        self,
        caches: {},
        fetch: async (url: string, init: RequestInit) => {
            fetched.push({ url, init });
            return reply();
        },
        Response,
        Request,
        Array,
        JSON,
        Promise
    });
    const click = async (action: string, data: unknown) => {
        const waits: Promise<unknown>[] = [];
        const close = vi.fn();
        listeners.get("notificationclick")?.({
            action,
            notification: { data, close },
            waitUntil: (promise: Promise<unknown>) => waits.push(promise)
        });
        await Promise.all(waits);
        return close;
    };
    const push = async (payload: unknown) => {
        const waits: Promise<unknown>[] = [];
        listeners.get("push")?.({
            data: { json: () => payload },
            waitUntil: (promise: Promise<unknown>) => waits.push(promise)
        });
        await Promise.all(waits);
    };
    return { click, push, fetched, opened, focused, shown, self };
}

const READ = {
    id: "read",
    text: "Mark as read",
    request: { url: "/api/chat/channels/c1/read", body: { messageId: "m1" } }
};

describe("a press on a notice the service worker drew", () => {
    it("makes the button's request with no tab open, and takes the notice down", async () => {
        const sw = worker([]);
        const close = await sw.click("read", { href: "/chat/c/c1/m1", actions: [READ] });
        expect(close).toHaveBeenCalled();
        expect(sw.fetched).toHaveLength(1);
        expect(sw.fetched[0]!.url).toBe("/api/chat/channels/c1/read");
        expect(sw.fetched[0]!.init).toMatchObject({ method: "POST", credentials: "same-origin" });
        expect(sw.fetched[0]!.init.body).toBe(JSON.stringify({ messageId: "m1" }));
        expect(sw.opened).toEqual([]);
    });

    it("makes no request anywhere but this Polaris's API", async () => {
        const sw = worker([]);
        const elsewhere = { ...READ, request: { url: "https://elsewhere.test/steal", body: {} } };
        await sw.click("read", { actions: [elsewhere] });
        expect(sw.fetched).toEqual([]);
    });

    it("brings an open window forward on the notice's page", async () => {
        const behind = { focused: false, told: [] as unknown[] };
        const sw = worker([behind]);
        await sw.click("", { href: "/chat/c/c1/m1", actions: [READ] });
        expect(sw.focused).toEqual([0]);
        expect(behind.told).toEqual([{ kind: "polaris-notice-open", href: "/chat/c/c1/m1" }]);
        expect(sw.fetched).toEqual([]);
    });

    it("opens a window on the notice's page when none is open", async () => {
        const sw = worker([]);
        await sw.click("", { href: "/chat/c/c1/m1", actions: [READ] });
        expect(sw.opened).toEqual(["/chat/c/c1/m1"]);
    });
});

const PROMPT = {
    title: "Fix the build asks for permission",
    body: "Bash: npm test",
    href: "/apps/agents/sessions/s1",
    tag: "agent-session:s1",
    requireInteraction: true,
    actions: ["allow", "deny", "always"].map((choice) => ({
        action: choice,
        title: choice,
        request: { url: "/api/agents/sessions/permission", body: { requestId: "r1", choice } }
    }))
};

describe("a pushed agent permission prompt", () => {
    it("draws as many buttons as the device has room for, each with its request", async () => {
        const sw = worker([]);
        await sw.push(PROMPT);
        const options = sw.shown[0]!.options as {
            actions: { action: string }[];
            data: { href: string; actions: { id: string }[] };
        };
        expect(options.actions.map((one) => one.action)).toEqual(["allow", "deny"]);
        expect(options.data.href).toBe("/apps/agents/sessions/s1");
        expect(options.data.actions.map((one) => one.id)).toEqual(["allow", "deny"]);
    });

    it("answers the prompt from the button with no tab open", async () => {
        const sw = worker([], () => Response.json({ value: { status: "allow" } }));
        await sw.push(PROMPT);
        const data = (sw.shown[0]!.options as { data: unknown }).data;
        await sw.click("allow", data);
        expect(sw.fetched[0]!.url).toBe("/api/agents/sessions/permission");
        expect(sw.fetched[0]!.init.body).toBe(JSON.stringify({ requestId: "r1", choice: "allow" }));
        expect(sw.opened).toEqual([]);
    });

    it("opens the session when the answer was turned down", async () => {
        const sw = worker([], () => Response.json({ value: { error: "Already answered" } }));
        await sw.push(PROMPT);
        await sw.click("deny", (sw.shown[0]!.options as { data: unknown }).data);
        expect(sw.opened).toEqual(["/apps/agents/sessions/s1"]);
    });
});

const QUESTION = {
    title: "Fix the build needs you",
    body: "The agent stopped to ask something.",
    href: "/polar?session=s1",
    tag: "agent-session:s1",
    actions: [{ action: "reply", title: "Reply", href: "/polar?session=s1&reply=1" }]
};

describe("a pushed agent question", () => {
    it("carries Reply as a button that opens the session's reply box", async () => {
        const sw = worker([]);
        await sw.push(QUESTION);
        const options = sw.shown[0]!.options as { data: { actions: { id: string; href: string | null }[] } };
        expect(options.data.actions).toEqual([{ id: "reply", request: null, href: "/polar?session=s1&reply=1" }]);
        await sw.click("reply", options.data);
        expect(sw.opened).toEqual(["/polar?session=s1&reply=1"]);
        expect(sw.fetched).toEqual([]);
    });

    it("brings an open window to the reply box rather than opening another", async () => {
        const open = { focused: true, told: [] as unknown[] };
        const sw = worker([open]);
        await sw.push(QUESTION);
        await sw.click("reply", (sw.shown[0]!.options as { data: unknown }).data);
        expect(open.told).toEqual([{ kind: "polaris-notice-open", href: "/polar?session=s1&reply=1" }]);
        expect(sw.opened).toEqual([]);
    });

    it("never opens a page on another site from a button", async () => {
        const sw = worker([]);
        await sw.push({ ...QUESTION, actions: [{ action: "reply", title: "Reply", href: "//elsewhere.test/x" }] });
        const data = (sw.shown[0]!.options as { data: { actions: { href: unknown }[] } }).data;
        expect(data.actions[0]!.href).toBeNull();
        await sw.click("reply", data);
        // Nothing to request and nowhere of its own: the notice's page instead.
        expect(sw.opened).toEqual(["/polar?session=s1"]);
    });

    it("opens the notice's page when a button's request points elsewhere", async () => {
        const sw = worker([]);
        const elsewhere = { ...READ, request: { url: "https://elsewhere.test/steal", body: {} } };
        await sw.click("read", { href: "/chat/c/c1/m1", actions: [elsewhere] });
        expect(sw.fetched).toEqual([]);
        expect(sw.opened).toEqual(["/chat/c/c1/m1"]);
    });

    it("opens the session from the notice itself where a device draws no buttons", async () => {
        const sw = worker([]);
        await sw.push(QUESTION);
        await sw.click("", (sw.shown[0]!.options as { data: unknown }).data);
        expect(sw.opened).toEqual(["/polar?session=s1"]);
    });
});

describe("the count on the installed app's icon", () => {
    it("follows the push, with every window closed", async () => {
        const counts: (number | "clear")[] = [];
        const sw = worker([]);
        sw.self.navigator = {
            setAppBadge: async (count: number) => void counts.push(count),
            clearAppBadge: async () => void counts.push("clear")
        };
        await sw.push({ title: "t", waiting: 3 });
        await sw.push({ title: "t", waiting: 0 });
        await sw.push({ title: "t" });
        expect(counts).toEqual([3, "clear"]);
        expect(sw.shown).toHaveLength(3);
    });
});
