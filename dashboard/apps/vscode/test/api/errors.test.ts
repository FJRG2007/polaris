import { Accounts } from "../../src/auth/accounts";
import { PolarisClient } from "../../src/api/client";
import { fakeContext } from "../support/context";
import { reply, stubServer } from "../support/server";
import { afterEach, describe, expect, it } from "vitest";

let close: (() => Promise<void>) | undefined;
afterEach(async () => close?.());

const failing = async (status: number, body: unknown) => {
    const server = await stubServer((_request, response) => reply(response, status, body));
    close = server.close;
    return new PolarisClient(server.origin, "top-secret").request("GET", "/x");
};

describe("what a failure says to do", () => {
    it.each([
        [403, { error: "No polar.use." }, /not allowed.*No polar\.use/],
        [404, "<html></html>", /too old.*Update it from Settings/],
        [404, { error: "No session with that id." }, /No session with that id/],
        [500, "", /error \(500\)/],
        [401, "", /Sign in again/]
    ])("for %i", async (status, body, words) => {
        await expect(failing(status, body)).rejects.toThrow(words);
    });

    it("says an unreachable server is unreachable, without the key", async () => {
        const server = await stubServer(() => {});
        await server.close();
        const caught = await new PolarisClient(server.origin, "top-secret").request("GET", "/x").catch((error: Error) => error);
        expect((caught as Error).message).toMatch(/Cannot reach/);
        expect(String((caught as Error).stack)).not.toContain("top-secret");
    });

    it("signs out here when the server no longer takes the key", async () => {
        const server = await stubServer((_request, response) => reply(response, 401, ""));
        close = server.close;
        const { context, secrets } = fakeContext();
        const accounts = new Accounts(context);
        await accounts.add({ origin: server.origin, name: "A", email: "a@example.com" }, "k");
        await (await accounts.client())!.request("GET", "/x").catch(() => {});
        await new Promise((resolve) => setImmediate(resolve));
        expect(accounts.lost).toBe(server.origin);
        expect(secrets.size).toBe(0);
    });
});
