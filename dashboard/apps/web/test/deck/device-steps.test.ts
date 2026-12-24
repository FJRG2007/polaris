/**
 * A Polaris Desktop custom action's Polaris steps: the session holds only the
 * step scopes its person holds now, the editor is offered only actions a press
 * does something with, an automation runs through `automations_run` and only
 * for somebody who may run one, and the run route refuses another site's
 * request, a viewed-as session and a step it cannot read before anything runs.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

let held = new Set<string>();
let viewing = false;
let throttled = false;
const tools: { name: string; input: unknown; caller: { scopes: readonly string[]; keyId: string | null; via?: string } }[] = [];
const decks: { action: string; options: unknown }[] = [];
let toolAnswer: { ok: true; structured: unknown } | { ok: false; message: string | null } = { ok: true, structured: null };

vi.mock("@/lib/session", () => ({ sessionCan: async (_user: unknown, scope: string) => held.has(scope) }));
vi.mock("@/lib/i18n/locale-service", () => ({ getUserLocale: async () => "en-US" }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: !throttled, retryAfterMs: 5_000 }) }));
vi.mock("@/lib/api-session", () => ({
    apiUser: async () => ({ id: "u1", email: "a@example.test", name: "A", isAdmin: false, sessionId: "s1", ...(viewing ? { viewingAs: { mode: "user" } } : {}) })
}));
vi.mock("@/lib/deck/tool-call", () => ({
    callTool: async (caller: (typeof tools)[number]["caller"], name: string, input: unknown) => {
        tools.push({ name, input, caller });
        return toolAnswer;
    }
}));
vi.mock("@/lib/deck/deck-service", () => ({
    deckCatalogue: async () => [
        { id: "chat.send", kind: "run", area: "chat", label: "Send", icon: "x", options: [], live: false },
        { id: "chat.unread", kind: "state", area: "chat", label: "Unread", icon: "x", options: [], live: true },
        { id: "places.light", kind: "toggle", area: "places", label: "Light", icon: "x", options: [], live: true },
        { id: "places.climate", kind: "dial", area: "places", label: "Heat", icon: "x", options: [], live: true },
        { id: "polaris.open", kind: "open", area: "polaris", label: "Open", icon: "x", options: [], live: false }
    ],
    runDeckAction: async (_caller: unknown, input: { action: string; options: unknown }, words: (key: string) => string) => {
        decks.push(input);
        return input.action === "deploy.restart" ? { ok: false, message: words("deck.errors.notAllowed") } : { ok: true };
    }
}));

const { deviceStepActions, deviceStepAutomations, deviceStepCaller, runDeviceStep } = await import("@/lib/deck/device-steps");
const { POST } = await import("@/app/api/plugins/steps/run/route");

const user = { id: "u1", email: "a@example.test", name: "A", isAdmin: false, sessionId: "s1" };
const AUTOMATION = "5b0b8f8e-3c43-4d55-8a3e-2f4f6f0c9a11";

function post(body: unknown, headers: Record<string, string> = { "content-type": "application/json" }): Request {
    return new Request("https://polaris.example/api/plugins/steps/run", { method: "POST", headers: { host: "polaris.example", ...headers }, body: JSON.stringify(body) });
}

beforeEach(() => {
    held = new Set(["chat.use", "automations.use", "home.control"]);
    viewing = false;
    throttled = false;
    tools.length = 0;
    decks.length = 0;
    toolAnswer = { ok: true, structured: null };
});

describe("Polaris steps of a custom action", () => {
    it("holds only the step scopes the person holds now, on no key", async () => {
        held.add("mail.use");
        held.add("vault.use");
        const caller = await deviceStepCaller(user);
        expect([...caller.scopes].sort()).toEqual(["automations.use", "chat.use", "home.control"]);
        expect(caller.keyId).toBeNull();
        expect(caller.via).toBe("device");
    });

    it("offers only actions a press does something with", async () => {
        const actions = await deviceStepActions(await deviceStepCaller(user));
        expect(actions.map((action) => action.id)).toEqual(["chat.send", "places.light"]);
    });

    it("lists automations through the tool, and none for somebody who may not run one", async () => {
        toolAnswer = { ok: true, structured: { automations: [{ id: AUTOMATION, name: "Lights off", published: true, enabled: false }], nextOffset: 50 } };
        const page = await deviceStepAutomations(await deviceStepCaller(user), "lights", 0);
        expect(page).toEqual({ items: [{ id: AUTOMATION, name: "Lights off", ready: false }], next: 50 });
        expect(tools[0]).toMatchObject({ name: "automations_list", input: { query: "lights", offset: 0, limit: 50 } });

        held.delete("automations.use");
        tools.length = 0;
        expect(await deviceStepAutomations(await deviceStepCaller(user), "", 0)).toEqual({ items: [], next: null });
        expect(tools).toHaveLength(0);
    });

    it("runs an automation by hand, says why it did not, and refuses one the person may not run", async () => {
        expect(await runDeviceStep(await deviceStepCaller(user), { kind: "automation", automation: AUTOMATION, label: "" })).toEqual({ ok: true });
        expect(tools[0]).toMatchObject({ name: "automations_run", input: { automation: AUTOMATION } });

        toolAnswer = { ok: false, message: "This automation is not published." };
        expect(await runDeviceStep(await deviceStepCaller(user), { kind: "automation", automation: AUTOMATION, label: "" })).toEqual({ ok: false, message: "This automation is not published." });

        held.delete("automations.use");
        tools.length = 0;
        const refused = await runDeviceStep(await deviceStepCaller(user), { kind: "automation", automation: AUTOMATION, label: "" });
        expect(refused.ok).toBe(false);
        expect(tools).toHaveLength(0);
    });

    it("runs an action through the deck's own check, in words written for a custom action", async () => {
        expect(await runDeviceStep(await deviceStepCaller(user), { kind: "action", action: "chat.send", options: { text: "hi" }, label: "" })).toEqual({ ok: true });
        expect(decks[0]).toEqual({ action: "chat.send", options: { text: "hi" } });
        const refused = await runDeviceStep(await deviceStepCaller(user), { kind: "action", action: "deploy.restart", options: {}, label: "" });
        expect(refused).toEqual({ ok: false, message: "You cannot do this in Polaris. Ask an administrator for access." });
    });
});

describe("POST /api/plugins/steps/run", () => {
    const step = { kind: "action", action: "chat.send", options: { text: "hi" } };

    it("runs a step sent by the desktop", async () => {
        const response = await POST(post({ step }));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ok: true });
    });

    it("refuses another site's request before reading anything", async () => {
        for (const headers of [{ "content-type": "text/plain" }, { "content-type": "application/json", origin: "https://evil.example" }, { "content-type": "application/json", "sec-fetch-site": "cross-site" }]) {
            const response = await POST(post({ step }, headers));
            expect(response.status, JSON.stringify(headers)).toBe(403);
        }
        expect(decks).toHaveLength(0);
    });

    it("refuses a viewed-as session, a step it cannot read and a person over the limit", async () => {
        viewing = true;
        expect((await POST(post({ step }))).status).toBe(403);
        viewing = false;
        expect((await POST(post({ step: { kind: "action", action: "Bad" } }))).status).toBe(400);
        throttled = true;
        expect((await POST(post({ step }))).status).toBe(429);
        expect(decks).toHaveLength(0);
    });

    it("answers a refusal with the sentence to show", async () => {
        const response = await POST(post({ step: { kind: "action", action: "deploy.restart" } }));
        expect(response.status).toBe(422);
        expect((await response.json()).message).toMatch(/cannot do this/);
    });
});
