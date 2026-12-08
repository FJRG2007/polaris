/**
 * Where the remote desktop gateway gets its secret and where it reports to
 * (desktop-gateway.mjs): with nothing new set, exactly what the WebSocket
 * sidecar always used - `POLARIS_AUTH_SECRET` and loopback on the app's port.
 */

import { describe, expect, it, vi } from "vitest";
import * as gateway from "../../desktop-gateway.mjs";

describe("gatewaySecret", () => {
    it("is POLARIS_AUTH_SECRET when no secret file is named", () => {
        expect(gateway.gatewaySecret({ POLARIS_AUTH_SECRET: "s3cret" })).toBe("s3cret");
        expect(gateway.gatewaySecret({})).toBe("");
    });

    it("reads the named file, trimmed, over the environment", () => {
        const read = vi.fn(() => "from-file\n");
        expect(gateway.gatewaySecret({ POLARIS_AUTH_SECRET: "env", POLARIS_DESKTOP_SECRET_FILE: "/shared/secret" }, read)).toBe("from-file");
        expect(read).toHaveBeenCalledWith("/shared/secret");
    });

    it("reads an unreadable file as no secret, never falling back to another", () => {
        const read = () => {
            throw new Error("ENOENT");
        };
        expect(gateway.gatewaySecret({ POLARIS_AUTH_SECRET: "env", POLARIS_DESKTOP_SECRET_FILE: "/missing" }, read)).toBe("");
    });
});

describe("sharedTicketKey", () => {
    it("finds the key once the dashboard has written it, and keeps it", () => {
        let clock = 0;
        const read = vi.fn((): string => {
            throw new Error("ENOENT");
        });
        const key = gateway.sharedTicketKey("/shared/secret", read, () => clock);
        expect(key()).toBeNull();
        clock += 1_000;
        expect(key()).toBeNull();
        expect(read).toHaveBeenCalledTimes(1);
        read.mockImplementation(() => "minted\n");
        clock += 30_000;
        expect(key()).toEqual(gateway.ticketKey("minted"));
        clock += 60_000;
        key();
        expect(read).toHaveBeenCalledTimes(2);
    });

    it("is no key when no file is named or the file is empty", () => {
        expect(gateway.sharedTicketKey(undefined)()).toBeNull();
        expect(gateway.sharedTicketKey("/shared/secret", () => "\n")()).toBeNull();
    });
});

describe("desktopCallbacks", () => {
    const answer = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status });

    it("posts the session log to the dashboard with the internal key", async () => {
        const fetchImpl = vi.fn(async () => answer(200));
        const { report } = gateway.desktopCallbacks({ base: "http://127.0.0.1:3000", internalKey: "k", fetchImpl });
        await report({ type: "open", sid: "a" });
        const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe("http://127.0.0.1:3000/api/deploy/remote-desktop");
        expect(init.method).toBe("POST");
        expect(init.headers).toEqual({ "content-type": "application/json", "x-internal-key": "k" });
        expect(JSON.parse(String(init.body))).toEqual({ type: "open", sid: "a" });
    });

    it("throws when the session log is refused", async () => {
        const { report } = gateway.desktopCallbacks({ base: "http://x", internalKey: "k", fetchImpl: async () => answer(500) });
        await expect(report({})).rejects.toThrow("remote desktop log answered 500");
    });

    it("asks for a network path's sign-in by session id, and answers null on any failure", async () => {
        const fetchImpl = vi.fn(async () => answer(200, { via: { user: "u" } }));
        const ok = gateway.desktopCallbacks({ base: "http://gw", internalKey: "k", fetchImpl });
        expect(await ok.fetchVia({ sid: "s", via: "n", other: "dropped" })).toEqual({ user: "u" });
        const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe("http://gw/api/deploy/remote-desktop/via");
        expect(JSON.parse(String(init.body))).toEqual({ sid: "s", via: "n" });

        const refused = gateway.desktopCallbacks({ base: "http://gw", internalKey: "k", fetchImpl: async () => answer(404) });
        expect(await refused.fetchVia({ sid: "s", via: "n" })).toBeNull();
        const down = gateway.desktopCallbacks({ base: "http://gw", internalKey: "k", fetchImpl: async () => Promise.reject(new Error("ECONNREFUSED")) });
        expect(await down.fetchVia({ sid: "s", via: "n" })).toBeNull();
    });
});
