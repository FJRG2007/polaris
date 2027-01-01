/**
 * Polar's sign_in tool: no field for a secret, the answer built from a checked
 * report only, the use written to the vault's log with who asked and where, and
 * a plain sentence when the browser cannot do it.
 */

import { asSchema } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const recordItemUse = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock("@/lib/vault/access-log", () => ({ recordItemUse }));

const relay = await import("@/lib/polar/browser-relay");
const { browserResult } = await import("@polaris/core/browser-agent");
const tool = await import("@/lib/polar/sign-in-tool");

const USER = "11111111-1111-4111-8111-111111111111";
const ITEM = "22222222-2222-4222-8222-222222222222";

const answered = (signIn: Record<string, unknown>) =>
    vi.fn(async () => ({
        kind: "answered" as const,
        result: { ok: true as const, tab: 3, signIn } as never
    }));

const options = (run: ReturnType<typeof answered>) => ({
    asker: tool.CHAT_ASKER,
    blocked: ["bank.example"],
    run
});

beforeEach(() => {
    recordItemUse.mockClear();
    relay.resetRelayForTests();
});

describe("sign_in input", () => {
    it("takes a tab and an opaque login, and no field for a secret or an address", async () => {
        const set = tool.polarSignInTools("u", options(answered({ state: "locked" })));
        const schema = asSchema(set.sign_in!.inputSchema);
        const check = async (value: unknown) => (await schema.validate!(value)).success;
        expect(await check({})).toBe(true);
        expect(await check({ tab: 1, login: "l_0123456789abcdef" })).toBe(true);
        for (const extra of [{ password: "x" }, { username: "x" }, { url: "https://a.test" }]) {
            expect(await check(extra)).toBe(false);
        }
        expect(await check({ login: ITEM })).toBe(false);
    });
});

describe("running a sign-in", () => {
    it("sends who asks and the blocked sites, and logs the use", async () => {
        const run = answered({ state: "signed-in", site: "site.example", used: ITEM });
        const result = await tool.runSignIn(USER, {}, options(run));
        expect(run).toHaveBeenCalledWith(USER, {
            kind: "signin",
            asker: tool.CHAT_ASKER,
            blocked: ["bank.example"]
        });
        expect(result).toMatchObject({ ok: true, state: "signed-in", site: "site.example" });
        expect(JSON.stringify(result)).not.toContain(ITEM);
        expect(recordItemUse).toHaveBeenCalledWith(USER, ITEM, "polar", {
            asker: "chat:polar",
            by: "",
            site: "site.example"
        });
    });

    it("logs nothing when nothing was filled", async () => {
        const run = answered({ state: "refused", reason: "denied", site: "site.example" });
        const result = await tool.runSignIn(USER, {}, options(run));
        expect(result.ok).toBe(false);
        expect(recordItemUse).not.toHaveBeenCalled();
    });

    it("refuses a report carrying anything nobody listed", async () => {
        const report = { state: "signed-in", password: "leak" };
        expect(browserResult.safeParse({ ok: true, tab: 1, signIn: report }).success).toBe(false);
        const result = await tool.runSignIn(USER, {}, options(answered(report)));
        expect(JSON.stringify(result)).not.toContain("leak");
    });

    it("says the browser is not connected in words the model can act on", async () => {
        const result = await tool.runSignIn(USER, {}, { asker: tool.CHAT_ASKER, blocked: [] });
        expect(result).toMatchObject({ ok: false, noBrowser: true });
    });

    it("asks for an update from an extension that cannot sign in", async () => {
        void relay.nextCommand(USER, "old", 10);
        const run = answered({ state: "signed-in" });
        const result = await tool.runSignIn(USER, {}, options(run));
        expect(result.text).toBe(tool.UPDATE_EXTENSION_TEXT);
        expect(run).not.toHaveBeenCalled();
        relay.noteExtension("old", "signin", ["site.example"]);
        await tool.runSignIn(USER, {}, options(run));
        expect(run).toHaveBeenCalled();
        expect(relay.signInSites(USER)).toEqual(["site.example"]);
    });
});
