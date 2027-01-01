/**
 * The egress proxy, run for real: the script Polaris ships is started with
 * node on a free port, the way the proxy's container starts it, and asked
 * through as a session's programs ask it. A listed host gets through; one that
 * is not gets a 403 that names it; a listed public name that resolves to a
 * private address is refused (no LAN, no metadata address), while a trusted
 * host reaches its own private address on its own port; plain HTTP is
 * forwarded only for what is allowed.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import { EGRESS_PROXY_SCRIPT, egressProxyEnv, proxyVariables } from "@/lib/agents/environments/egress-proxy";

let proxy: ChildProcess;
let proxyPort = 0;
let target: http.Server;
let targetPort = 0;

function freePort(): Promise<number> {
    return new Promise((resolve) => {
        const server = net.createServer();
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address() as net.AddressInfo;
            server.close(() => resolve(port));
        });
    });
}

/** A CONNECT through the proxy: the status line it answers with. */
function connect(host: string, port: number, through = proxyPort): Promise<string> {
    return new Promise((resolve, reject) => {
        const socket = net.connect(through, "127.0.0.1", () => {
            socket.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`);
        });
        let said = "";
        socket.on("data", (chunk) => {
            said += chunk.toString("utf8");
            if (said.includes("\r\n\r\n")) {
                socket.destroy();
                resolve(said);
            }
        });
        socket.on("error", reject);
        socket.on("close", () => resolve(said));
    });
}

function plainGet(url: string, hostHeader?: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
        const request = http.request({ host: "127.0.0.1", port: proxyPort, method: "GET", path: url, headers: { host: hostHeader ?? new URL(url).host } }, (response) => {
            let body = "";
            response.on("data", (chunk) => (body += chunk));
            response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
        });
        request.on("error", reject);
        request.end();
    });
}

async function start(policy: unknown): Promise<{ child: ChildProcess; port: number }> {
    const port = await freePort();
    const file = join(mkdtempSync(join(tmpdir(), "polaris-egress-")), "proxy.js");
    writeFileSync(file, EGRESS_PROXY_SCRIPT);
    const child = spawn(process.execPath, [file], {
        env: {
            ...egressProxyEnv(policy),
            POLARIS_EGRESS_PORT: String(port),
            POLARIS_EGRESS_BIND: "127.0.0.1",
            PATH: process.env.PATH ?? ""
        },
        stdio: ["ignore", "pipe", "pipe"]
    });
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("the proxy did not start")), 10_000);
        child.stdout?.on("data", (chunk: Buffer) => {
            if (chunk.toString().includes("listening")) {
                clearTimeout(timer);
                resolve();
            }
        });
        child.on("exit", (code) => reject(new Error(`the proxy exited with ${code}`)));
    });
    return { child, port };
}

beforeAll(async () => {
    target = http.createServer((req, res) =>
        res.end(req.url === "/host" ? `host ${req.headers.host}` : "hello from the target")
    );
    await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
    targetPort = (target.address() as net.AddressInfo).port;
    ({ child: proxy, port: proxyPort } = await start({
        // `localhost` listed as a public name: it resolves to loopback,
        // which only a trusted entry may reach.
        exact: ["localhost", "blocked-public.invalid"],
        suffixes: [],
        trusted: [`127.0.0.1:${targetPort}`]
    }));
}, 20_000);

afterAll(() => {
    proxy?.kill();
    target?.close();
});

describe("the egress proxy", () => {
    it("tunnels to a trusted host on its own port", async () => {
        expect(await connect("127.0.0.1", targetPort)).toMatch(/^HTTP\/1\.1 200/);
    });

    it("refuses a host the policy does not list, naming it", async () => {
        const answer = await connect("example.com", 443);
        expect(answer).toMatch(/^HTTP\/1\.1 403/);
        expect(answer).toContain("example.com");
        expect(answer.toLowerCase()).toContain("x-polaris-egress: blocked");
    });

    it("refuses a listed public name that resolves to a private address", async () => {
        expect(await connect("localhost", 443)).toMatch(/^HTTP\/1\.1 502/);
    });

    it("refuses another port of a trusted host, and an address nobody listed", async () => {
        expect(await connect("127.0.0.1", 22)).toMatch(/^HTTP\/1\.1 403/);
        expect(await connect("169.254.169.254", 80)).toMatch(/^HTTP\/1\.1 403/);
        expect(await connect("[::1]", 443)).toMatch(/^HTTP\/1\.1 403/);
    });

    it("takes a service's name for the services beside it alone", async () => {
        const { child, port } = await start({ exact: [], suffixes: [], trusted: [], beside: true });
        try {
            // Not a way back into the proxy, nor to an address written as a number.
            expect(await connect("localhost", targetPort, port)).toMatch(/^HTTP\/1\.1 403/);
            expect(await connect("2130706433", targetPort, port)).toMatch(/^HTTP\/1\.1 403/);
            expect(await connect("example.com", 443, port)).toMatch(/^HTTP\/1\.1 403/);
            // A name nothing beside it has.
            expect(await connect("nobody.polaris.internal", 80, port)).toMatch(/^HTTP\/1\.1 502/);
        } finally {
            child.kill();
        }
    });

    it("forwards plain HTTP only where allowed", async () => {
        expect(await plainGet(`http://127.0.0.1:${targetPort}/`)).toEqual({ status: 200, body: "hello from the target" });
        const refused = await plainGet("http://example.com/");
        expect(refused.status).toBe(403);
        expect(refused.body).toContain("example.com");
    });

    it("sends plain HTTP with the Host it allowed, never another name the client put in the header", async () => {
        const answer = await plainGet(`http://127.0.0.1:${targetPort}/host`, "metadata.internal");
        expect(answer).toEqual({ status: 200, body: `host 127.0.0.1:${targetPort}` });
    });

    it("judges an IPv4 address carried in IPv6 as the IPv4 address", () => {
        const dir = mkdtempSync(join(tmpdir(), "polaris-egress-"));
        const file = join(dir, "proxy.js");
        writeFileSync(file, EGRESS_PROXY_SCRIPT);
        const { isPrivate } = createRequire(import.meta.url)(file) as { isPrivate: (ip: string) => boolean };
        for (const ip of ["::ffff:127.0.0.1", "::ffff:7f00:1", "::127.0.0.1", "::7f00:1", "::ffff:a9fe:a9fe", "::ffff:10.0.0.1"])
            expect(isPrivate(ip), ip).toBe(true);
        for (const ip of ["::ffff:8.8.8.8", "::ffff:808:808", "2606:4700::1111", "8.8.8.8"]) expect(isPrivate(ip), ip).toBe(false);
    });

    it("reads the server name a real TLS hello asks for, and nothing else", async () => {
        const dir = mkdtempSync(join(tmpdir(), "polaris-egress-"));
        const file = join(dir, "proxy.js");
        writeFileSync(file, EGRESS_PROXY_SCRIPT);
        type Hello = { done: boolean; tls?: boolean; name?: string | null };
        const { helloName } = createRequire(import.meta.url)(file) as { helloName: (buf: Buffer) => Hello };
        // What Node's own TLS client sends first, caught by a server that never answers.
        const helloFor = (servername: string | undefined) =>
            new Promise<Buffer>((resolve) => {
                const catcher = net.createServer((socket) => {
                    socket.once("data", (chunk: Buffer) => {
                        socket.destroy();
                        catcher.close();
                        resolve(chunk);
                    });
                });
                catcher.listen(0, "127.0.0.1", () => {
                    const { port } = catcher.address() as net.AddressInfo;
                    const client = tls.connect({ host: "127.0.0.1", port, servername, rejectUnauthorized: false });
                    client.on("error", () => undefined);
                });
            });
        const named = await helloFor("API.Example.com");
        expect(helloName(named)).toEqual({ done: true, tls: true, name: "api.example.com" });
        // An address names no server: there is nothing to compare.
        expect(helloName(await helloFor(undefined))).toEqual({ done: true, tls: true, name: null });
        // Still arriving, byte by byte.
        expect(helloName(named.subarray(0, 3))).toEqual({ done: false });
        expect(helloName(named.subarray(0, named.length - 1))).toEqual({ done: false });
        // Not TLS at all.
        expect(helloName(Buffer.from("GET / HTTP/1.1\r\n\r\n"))).toEqual({ done: true, tls: false });
        // A record claiming more than TLS allows is not read as one.
        expect(helloName(Buffer.from([0x16, 0x03, 0x01, 0xff, 0xff]))).toEqual({ done: true, tls: false });
        // Truncated inside: never throws, never invents a name.
        const cut = Buffer.from(named.subarray(0, 60));
        cut.writeUInt16BE(55, 3);
        expect(() => helloName(cut)).not.toThrow();
        expect(helloName(cut).name ?? null).toBeNull();
    });

    it("is pointed at by both spellings of the proxy variables, and Node's own", () => {
        const env = proxyVariables("polaris-session-x-egress");
        expect(env.HTTPS_PROXY).toBe("http://polaris-session-x-egress:3128");
        expect(env.https_proxy).toBe(env.HTTPS_PROXY);
        expect(env.HTTP_PROXY).toBe(env.HTTPS_PROXY);
        expect(env.NO_PROXY).toContain("localhost");
        expect(env.NODE_USE_ENV_PROXY).toBe("1");
    });

    it("travels without a control character in any variable", () => {
        for (const value of Object.values(egressProxyEnv({ exact: ["a.com"], suffixes: [], trusted: [] }))) {
            expect(/[\u0000-\u001f]/.test(value)).toBe(false);
        }
    });
});
