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
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import net from "node:net";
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
function connect(host: string, port: number): Promise<string> {
    return new Promise((resolve, reject) => {
        const socket = net.connect(proxyPort, "127.0.0.1", () => {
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

function plainGet(url: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
        const request = http.request({ host: "127.0.0.1", port: proxyPort, method: "GET", path: url, headers: { host: new URL(url).host } }, (response) => {
            let body = "";
            response.on("data", (chunk) => (body += chunk));
            response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
        });
        request.on("error", reject);
        request.end();
    });
}

beforeAll(async () => {
    target = http.createServer((_req, res) => res.end("hello from the target"));
    await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
    targetPort = (target.address() as net.AddressInfo).port;
    proxyPort = await freePort();
    const dir = mkdtempSync(join(tmpdir(), "polaris-egress-"));
    const file = join(dir, "proxy.js");
    writeFileSync(file, EGRESS_PROXY_SCRIPT);
    proxy = spawn(process.execPath, [file], {
        env: {
            ...egressProxyEnv({
                // `localhost` listed as a public name: it resolves to loopback,
                // which only a trusted entry may reach.
                exact: ["localhost", "blocked-public.invalid"],
                suffixes: [],
                trusted: [`127.0.0.1:${targetPort}`]
            }),
            POLARIS_EGRESS_PORT: String(proxyPort),
            POLARIS_EGRESS_BIND: "127.0.0.1",
            PATH: process.env.PATH ?? ""
        },
        stdio: ["ignore", "pipe", "pipe"]
    });
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("the proxy did not start")), 10_000);
        proxy.stdout?.on("data", (chunk: Buffer) => {
            if (chunk.toString().includes("listening")) {
                clearTimeout(timer);
                resolve();
            }
        });
        proxy.on("exit", (code) => reject(new Error(`the proxy exited with ${code}`)));
    });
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

    it("forwards plain HTTP only where allowed", async () => {
        expect(await plainGet(`http://127.0.0.1:${targetPort}/`)).toEqual({ status: 200, body: "hello from the target" });
        const refused = await plainGet("http://example.com/");
        expect(refused.status).toBe(403);
        expect(refused.body).toContain("example.com");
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
