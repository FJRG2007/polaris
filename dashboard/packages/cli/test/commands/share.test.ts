/**
 * `plr share`: the flags are checked before Polaris is asked anything, only the
 * public half of the key travels, the engine runs with the config this end
 * rendered, and the share is stopped when the command ends.
 */

import { parse } from "../../src/args.js";
import { describe, expect, it } from "vitest";
import { CliError } from "../../src/errors.js";
import { resolve } from "../../src/commands.js";
import { scriptedFetch, testContext } from "../helpers/context.js";
import { share, shareRequest, type Engine, type ShareRuntime } from "../../src/commands/share.js";

const URL = "https://polaris.example.com";
const TOKEN = "plk_TESTONLY.fixture-secret-value-0123456789";
const env = { POLARIS_TOKEN: TOKEN, POLARIS_URL: URL };
const ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
// Fixture keys: 32 zero bytes and 32 0x01 bytes, in WireGuard's base64 form.
const LOCAL = { privateKey: Buffer.alloc(32, 0).toString("base64"), publicKey: Buffer.alloc(32, 1).toString("base64") };
const SERVER_KEY = Buffer.alloc(32, 2).toString("base64");

function opened(protocol = "http") {
    return {
        id: ID,
        name: "demo",
        protocol,
        address: protocol === "http" ? "https://demo.plr.example.com" : "203.0.113.10:41000",
        endpoint: "203.0.113.10:51820",
        serverPublicKey: SERVER_KEY,
        localAddress: "10.214.0.2",
        serverAddress: "10.214.0.1",
        expiresAt: null,
        temporary: true,
        heartbeatSeconds: 30
    };
}

function fakeRuntime(options: { interruptAfterStart?: boolean } = {}) {
    const configs: string[] = [];
    let stopped = 0;
    const runtime: ShareRuntime = {
        keyPair: () => LOCAL,
        ensureEngine: async () => "/opt/polaris-tunnel",
        start: async (_bin, config): Promise<Engine> => {
            configs.push(config);
            let end: (code: number | null) => void = () => undefined;
            const exited = new Promise<number | null>((resolve) => (end = resolve));
            return { exited, stop: () => (stopped += 1, end(0)) };
        },
        interrupted: () => (options.interruptAfterStart ? Promise.resolve() : new Promise(() => undefined))
    };
    return { runtime, configs, stopped: () => stopped };
}

function flags(argv: string[]) {
    return parse(argv).flags;
}

describe("plr share flags", () => {
    it("is reached as plr share PORT", () => {
        const resolved = resolve(["share", "3000", "--public"]);
        expect(resolved.kind).toBe("run");
        if (resolved.kind === "run") {
            expect(resolved.group.noun).toBe("tunnel");
            expect(resolved.command.verb).toBe("share");
            expect(resolved.args).toEqual(["3000", "--public"]);
        }
    });

    it("refuses public HTTP nobody chose", () => {
        expect(() => shareRequest(flags([]), ["3000"])).toThrow(/--password.*--org-only.*--public/);
    });

    it("refuses a port that is not one", () => {
        for (const port of ["0", "70000", "web", ""]) expect(() => shareRequest(flags(["--public"]), [port])).toThrow(CliError);
    });

    it("keeps passwords and sign-in to HTTP", () => {
        expect(() => shareRequest(flags(["--tcp", "--password"]), ["25565"])).toThrow(/only protects HTTP/);
        expect(shareRequest(flags(["--udp"]), ["19132"])).toMatchObject({ protocol: "udp", access: "public" });
    });

    it("reads name, expiry, org and server", () => {
        const request = shareRequest(
            flags(["--name", "Demo-App", "--expires", "2h", "--org-only", "--org", ID, "--keep"]),
            ["8080"]
        );
        expect(request).toEqual({
            port: 8080,
            protocol: "http",
            name: "demo-app",
            access: "org",
            orgId: ID,
            expiresIn: 7200,
            keep: true,
            serverId: undefined
        });
        expect(() => shareRequest(flags(["--public", "--name", "www"]), ["80"])).toThrow(/reserved/);
        expect(() => shareRequest(flags(["--public", "--expires", "2y"]), ["80"])).toThrow(/--expires/);
    });
});

describe("plr share", () => {
    it("sends only the public key, runs the engine, and stops the share at the end", async () => {
        let beats = 0;
        const { fetch, seen } = scriptedFetch({
            "POST /api/v1/tunnels/shares": () => Response.json(opened(), { status: 201 }),
            [`POST /api/v1/tunnels/shares/${ID}/heartbeat`]: () =>
                Response.json({ alive: (beats += 1) < 3, endpoint: "203.0.113.10:51820" }),
            [`DELETE /api/v1/tunnels/shares/${ID}`]: () => Response.json({ stopped: true })
        });
        const { context, stdout } = await testContext({ fetch, env });
        const fake = fakeRuntime();
        await expect(share(context, flags(["--public"]), ["3000"], fake.runtime)).rejects.toThrow(
            /Polaris ended this share/
        );
        const post = seen.find((request) => request.method === "POST" && request.url.endsWith("/shares"));
        expect(post?.body).toMatchObject({
            port: 3000,
            protocol: "http",
            access: "public",
            confirmPublic: true,
            origin: "cli",
            originLabel: "test-laptop",
            publicKey: LOCAL.publicKey
        });
        // The private half never leaves this machine.
        for (const request of seen) expect(JSON.stringify(request.body ?? "")).not.toContain(LOCAL.privateKey);
        expect(fake.configs[0]).toContain("Endpoint = 203.0.113.10:51820");
        expect(fake.configs[0]).toContain("[TCPServerTunnel]");
        expect(fake.configs[0]).toContain("Target = 127.0.0.1:3000");
        expect(stdout()).toContain("https://demo.plr.example.com");
        expect(seen.some((request) => request.method === "DELETE")).toBe(true);
        expect(fake.stopped()).toBeGreaterThan(0);
    });

    it("asks for the password instead of taking it on the command line", async () => {
        const { fetch, seen } = scriptedFetch({
            "POST /api/v1/tunnels/shares": () => Response.json(opened(), { status: 201 }),
            [`DELETE /api/v1/tunnels/shares/${ID}`]: () => Response.json({ stopped: true })
        });
        const { context } = await testContext({ fetch, env, secret: "fixture-pass-123\n" });
        const fake = fakeRuntime({ interruptAfterStart: true });
        await share(context, flags(["--password"]), ["3000"], fake.runtime);
        const post = seen.find((request) => request.method === "POST");
        expect(post?.body).toMatchObject({ access: "password", password: "fixture-pass-123" });
    });

    it("dials the new endpoint when the public end moves, and keeps a --keep share", async () => {
        let beats = 0;
        const { fetch, seen } = scriptedFetch({
            "POST /api/v1/tunnels/shares": () => Response.json(opened("udp"), { status: 201 }),
            [`POST /api/v1/tunnels/shares/${ID}/heartbeat`]: () =>
                Response.json({ alive: (beats += 1) < 2, endpoint: "198.51.100.7:51820" })
        });
        const { context } = await testContext({ fetch, env });
        const fake = fakeRuntime();
        await expect(share(context, flags(["--udp", "--keep"]), ["19132"], fake.runtime)).rejects.toThrow(CliError);
        expect(fake.configs).toHaveLength(2);
        expect(fake.configs[0]).toContain("[UDPServerTunnel]");
        expect(fake.configs[1]).toContain("Endpoint = 198.51.100.7:51820");
        expect(seen.some((request) => request.method === "DELETE")).toBe(false);
    });
});
