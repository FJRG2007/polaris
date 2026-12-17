/**
 * The account switcher survives an update.
 *
 * Reported 2026-12-17: after an update the account switcher on a page opened
 * before it never loaded, and Retry asked for the same dead server action id
 * every time. Its reads and presses go through one route whose path is the same
 * in every build, and the answer is what the action answered.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const listed = {
    accounts: [
        {
            id: "s1",
            userId: "u1",
            name: "Ada",
            email: "ada@example.test",
            image: null,
            active: true
        }
    ],
    room: 3,
    max: 4
};
const calls: string[] = [];

vi.mock("@/lib/session", () => ({ backgroundUser: async () => null }));
vi.mock("@/lib/same-origin", () => ({ sameOrigin: () => true, sameOriginRead: () => true }));
vi.mock("@/app/device-account-actions", () => ({
    deviceAccountsAction: async () => (calls.push("list"), listed),
    switchAccountAction: async (id: string) => (calls.push(`switch:${id}`), {}),
    signOutAccountAction: async (id: string | null) => (calls.push(`sign-out:${id}`), {}),
    signOutAllAccountsAction: async () => (calls.push("sign-out-all"), {}),
    prepareAddAccountAction: async () => (calls.push("prepare-add"), {})
}));

const { POST } = await import("@/app/api/account/device-accounts/[op]/route");

const ID = "0b9d6a40-5c4f-4d4e-8a55-1f2a3b4c5d6e";

function post(op: string, body: unknown): Promise<Response> {
    const request = new Request(`http://polaris.test/api/account/device-accounts/${op}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
    });
    return POST(request, { params: Promise.resolve({ op }) });
}

afterEach(() => {
    calls.length = 0;
    vi.unstubAllGlobals();
});

describe("the account switcher's route", () => {
    it("answers the list without a session, as the action does", async () => {
        const response = await post("list", {});

        expect(response.status).toBe(200);
        const body = (await response.json()) as { value: typeof listed };
        expect(body.value.accounts[0]?.name).toBe("Ada");
        expect(calls).toEqual(["list"]);
    });

    it("runs each press with its session id", async () => {
        await post("switch", { sessionId: ID });
        await post("sign-out", { sessionId: ID });
        await post("sign-out-all", {});
        await post("prepare-add", {});

        expect(calls).toEqual([`switch:${ID}`, `sign-out:${ID}`, "sign-out-all", "prepare-add"]);
    });

    it("signs the active account out without an id, and still refuses a bad one", async () => {
        expect((await post("sign-out", {})).status).toBe(200);
        expect((await post("sign-out", { sessionId: null })).status).toBe(200);
        expect((await post("sign-out", { sessionId: "not-an-id" })).status).toBe(400);
        expect((await post("switch", {})).status).toBe(400);

        expect(calls).toEqual(["sign-out:null", "sign-out:null"]);
    });

    it("refuses what is not a session id, and a step that does not exist", async () => {
        expect((await post("switch", { sessionId: "not-an-id" })).status).toBe(400);
        expect((await post("nope", {})).status).toBe(404);
        expect(calls).toEqual([]);
    });
});

describe("the browser's half", () => {
    it("asks the route with a timeout, never an action", async () => {
        const fetched = vi.fn(async () => Response.json({ value: { ...listed } }));
        vi.stubGlobal("fetch", fetched);
        const { listDeviceAccounts } = await import("@/lib/device-account-requests");

        const answer = await listDeviceAccounts();

        const [url, init] = fetched.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe("/api/account/device-accounts/list");
        expect(init.signal).toBeInstanceOf(AbortSignal);
        expect(answer.accounts).toHaveLength(1);
    });

    it("signs the active account out through the route as well", async () => {
        const fetched = vi.fn(async () => Response.json({ value: { error: "refused" } }));
        vi.stubGlobal("fetch", fetched);
        const { signOut } = await import("@/lib/auth-client");

        expect(await signOut()).toBe("refused");

        const [url, init] = fetched.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe("/api/account/device-accounts/sign-out");
        expect(init.body).toBe("{}");
    });

    it("rejects when the server does not answer, so the switcher shows Try again", async () => {
        vi.stubGlobal("fetch", async () => new Response("bad gateway", { status: 502 }));
        const { listDeviceAccounts } = await import("@/lib/device-account-requests");

        await expect(listDeviceAccounts()).rejects.toThrow("502");
    });
});
