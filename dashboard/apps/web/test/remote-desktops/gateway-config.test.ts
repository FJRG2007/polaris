/**
 * Where the remote desktop gateway gets its secret and where it reports to
 * (desktop-gateway.mjs): with nothing new set, exactly what the WebSocket
 * sidecar always used - `POLARIS_AUTH_SECRET` and loopback on the app's port.
 */

import { describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as gateway from "../../desktop-gateway.mjs";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";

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
        const { report } = gateway.desktopCallbacks({ base: "http://x", internalKey: "k", fetchImpl: async () => answer(500), retryMs: [] });
        await expect(report({})).rejects.toThrow("remote desktop log answered 500");
    });

    it("sends the log again while the dashboard is restarting, asking the key on every call", async () => {
        const replies = [Promise.reject(new Error("ECONNREFUSED")), Promise.resolve(answer(502)), Promise.resolve(answer(200))];
        const fetchImpl = vi.fn(() => replies.shift()!);
        const keys = ["", "late", "late"];
        const sleep = vi.fn(async () => {});
        const { report } = gateway.desktopCallbacks({ base: "http://x", internalKey: () => keys.shift()!, fetchImpl, retryMs: [1, 2, 3], sleep });
        await report({ sid: "s" });
        expect(fetchImpl).toHaveBeenCalledTimes(3);
        expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([1, 2]);
        const headers = (fetchImpl.mock.calls[2] as unknown as [string, RequestInit])[1].headers as Record<string, string>;
        expect(headers["x-internal-key"]).toBe("late");
    });

    it("gives up at once on a refusal, and after the last wait on an outage", async () => {
        const refused = vi.fn(async () => answer(403));
        const sleep = vi.fn(async () => {});
        await expect(gateway.desktopCallbacks({ base: "http://x", internalKey: "k", fetchImpl: refused, retryMs: [1, 2], sleep }).report({})).rejects.toThrow("403");
        expect(refused).toHaveBeenCalledTimes(1);
        const down = vi.fn(async () => Promise.reject(new Error("ECONNREFUSED")));
        await expect(gateway.desktopCallbacks({ base: "http://x", internalKey: "k", fetchImpl: down, retryMs: [1, 2], sleep }).report({})).rejects.toThrow("ECONNREFUSED");
        expect(down).toHaveBeenCalledTimes(3);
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

describe("retryableReport", () => {
    it("retries no answer, a busy or failing dashboard, and nothing else", () => {
        expect(gateway.retryableReport(new Error("x"), 0)).toBe(true);
        expect(gateway.retryableReport(null, 500)).toBe(true);
        expect(gateway.retryableReport(null, 503)).toBe(true);
        expect(gateway.retryableReport(null, 429)).toBe(true);
        expect(gateway.retryableReport(null, 400)).toBe(false);
        expect(gateway.retryableReport(null, 403)).toBe(false);
    });
});

describe("gatewayDir", () => {
    it("is the mount both containers share unless one is named", () => {
        expect(gateway.gatewayDir({})).toBe("/desktop-gateway");
        expect(gateway.gatewayDir({ POLARIS_DESKTOP_GATEWAY_DIR: "/elsewhere" })).toBe("/elsewhere");
    });
});

describe("probeRequest", () => {
    it("reads a Check request and refuses anything else", () => {
        expect(gateway.probeRequest({ host: "pc.lan", port: 3389 })).toEqual({ host: "pc.lan", port: 3389, via: null, capture: false });
        expect(gateway.probeRequest({ host: "pc", port: "5900", via: { id: "n" }, capture: true })).toEqual({ host: "pc", port: 5900, via: { id: "n" }, capture: true });
        expect(gateway.probeRequest(null)).toBeNull();
        expect(gateway.probeRequest({ host: "", port: 1 })).toBeNull();
        expect(gateway.probeRequest({ host: "x".repeat(254), port: 1 })).toBeNull();
        expect(gateway.probeRequest({ host: "pc", port: 0 })).toBeNull();
        expect(gateway.probeRequest({ host: "pc", port: 65536 })).toBeNull();
    });
});

describe("createVolumeSpentSet", () => {
    const sid = "0b0e7d3c-5d0a-4a64-9a8e-3a1c2b4d5e6f";

    it("refuses a ticket another process already spent on the same volume", () => {
        const dir = mkdtempSync(join(tmpdir(), "spent-"));
        try {
            const now = 1_000;
            const one = gateway.createVolumeSpentSet(dir);
            const other = gateway.createVolumeSpentSet(dir);
            expect(one.spend({ sid, exp: now + 60_000 }, now)).toBe(true);
            expect(one.spend({ sid, exp: now + 60_000 }, now)).toBe(false);
            expect(other.spend({ sid, exp: now + 60_000 }, now)).toBe(false);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("still refuses what this process has seen when the volume cannot be written", () => {
        const failing = {
            mkdirSync: () => {
                throw Object.assign(new Error("EACCES"), { code: "EACCES" });
            },
            readdirSync: () => [],
            readFileSync: () => "",
            unlinkSync: () => {},
            writeFileSync: () => {}
        };
        const set = gateway.createVolumeSpentSet("/nowhere", failing as never);
        expect(set.spend({ sid, exp: 5_000 }, 1_000)).toBe(true);
        expect(set.spend({ sid, exp: 5_000 }, 1_000)).toBe(false);
    });

    it("sweeps entries that have expired", () => {
        const dir = mkdtempSync(join(tmpdir(), "spent-"));
        try {
            const set = gateway.createVolumeSpentSet(dir);
            expect(set.spend({ sid, exp: 2_000 }, 1_000)).toBe(true);
            const later = gateway.createVolumeSpentSet(dir);
            expect(later.spend({ sid: "1b0e7d3c-5d0a-4a64-9a8e-3a1c2b4d5e6f", exp: 200_000 }, 100_000)).toBe(true);
            expect(readdirSync(join(dir, "spent"))).toEqual(["1b0e7d3c-5d0a-4a64-9a8e-3a1c2b4d5e6f"]);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
