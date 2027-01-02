import { Accounts } from "../../src/auth/accounts";
import { signIn } from "../../src/auth/sign-in";
import { parseAddress } from "../../src/auth/address";
import { fakeContext } from "../support/context";
import { reply, stubServer } from "../support/server";
import { afterEach, describe, expect, it, vi } from "vitest";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
    await close?.();
    vi.restoreAllMocks();
});

describe("the address", () => {
    it("is https unless the host cannot be reached from outside", () => {
        expect(parseAddress("polaris.example.com/drive")).toEqual({ ok: true, origin: "https://polaris.example.com" });
        for (const local of ["http://localhost:3000", "http://192.168.1.4", "http://nas.local", "http://[::1]:3000", "http://nas"])
            expect(parseAddress(local).ok, local).toBe(true);
        expect(parseAddress("http://polaris.example.com")).toEqual({ ok: false, problem: "insecure" });
        expect(parseAddress("http://172.32.0.1")).toEqual({ ok: false, problem: "insecure" });
        expect(parseAddress("https://user:pw@example.com")).toEqual({ ok: false, problem: "credentials" });
        expect(parseAddress("file:///etc")).toEqual({ ok: false, problem: "invalid" });
    });
});

describe("signing in", () => {
    it("opens the approval page, collects the key and stores it only as a secret", async () => {
        let polls = 0;
        const server = await stubServer((request, response) => {
            if (request.url === "/api/vscode/authorize")
                return reply(response, 200, {
                    userCode: "ABCD1234",
                    deviceCode: "d".repeat(32),
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    pollMs: 1,
                    approvePath: "/account/vscode?code=ABCD1234"
                });
            if (request.url === "/api/vscode/authorize/claim")
                return reply(
                    response,
                    200,
                    ++polls < 2 ? { status: "pending" } : { status: "approved", token: "secret-key", account: { name: "A", email: "a@example.com" } }
                );
            return reply(response, 204, "");
        });
        close = server.close;
        const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
        const opened: string[] = [];
        const done = await signIn(
            server.origin,
            { name: "laptop", version: "0.1.0" },
            { open: (url) => opened.push(url), wait: async () => {} },
            new AbortController().signal
        );
        expect(opened).toEqual([`${server.origin}/account/vscode?code=ABCD1234`]);

        const { context, state, secrets } = fakeContext();
        const accounts = new Accounts(context);
        await accounts.add({ origin: server.origin, name: done.name, email: done.email }, done.token);
        expect([...secrets.values()]).toEqual(["secret-key"]);
        expect(JSON.stringify([...state.values()])).not.toContain("secret-key");

        expect(await accounts.signOut()).toBe(true);
        const revoke = server.seen.at(-1);
        expect([revoke?.method, revoke?.url, revoke?.authorization]).toEqual(["DELETE", "/api/vscode/session", "Bearer secret-key"]);
        expect(secrets.size).toBe(0);
        expect(accounts.active()).toBeUndefined();
        for (const log of logs) expect(JSON.stringify(log.mock.calls)).not.toContain("secret-key");
    });

    it("says so when the browser turns it away", async () => {
        const server = await stubServer((request, response) =>
            request.url === "/api/vscode/authorize"
                ? reply(response, 200, {
                      userCode: "ABCD1234",
                      deviceCode: "d".repeat(32),
                      expiresAt: new Date(Date.now() + 60_000).toISOString(),
                      pollMs: 1,
                      approvePath: "/account/vscode"
                  })
                : reply(response, 200, { status: "denied" })
        );
        close = server.close;
        await expect(
            signIn(server.origin, { name: "x", version: "1" }, { open: () => {}, wait: async () => {} }, new AbortController().signal)
        ).rejects.toThrow("turned away");
    });
});
