/**
 * Network secrets, run for real: the proxy script Polaris ships started with
 * node, the way its container starts it, between a client that trusts only
 * the certificate authority the proxy publishes and HTTPS servers whose
 * certificates come from a test authority the proxy is told is public (the
 * way a container trusts the system store, through NODE_EXTRA_CA_CERTS).
 *
 * - The bound host's requests get the secret's header, and a value the
 *   client sent for that header is dropped, never forwarded beside it.
 * - Every other host is tunneled untouched: the client sees the server's own
 *   certificate and its own headers arrive as it sent them.
 * - The real host is verified: a certificate from another authority, or for
 *   another name, gets a 502 and the secret is never sent to it.
 * - Plain HTTP never carries a secret, and the secret is never in the
 *   proxy's own output.
 * - The authority is name-constrained to the bound hosts, kept across a
 *   restart, and made again for a different set of hosts.
 * - An open proxy (full network access) reads the bound host and tunnels
 *   everything else, private addresses included, as the container would.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import type { KeyObject } from "node:crypto";
import { EGRESS_CA_PATH, EGRESS_PROXY_SCRIPT, egressProxyEnv, type InjectedHeader } from "@/lib/agents/environments/egress-proxy";

interface Minter {
    mintCa(hosts: string[]): { key: KeyObject; cert: string };
    mintLeaf(ca: { key: KeyObject; cert: string }, keys: { publicKey: KeyObject; privateKey: KeyObject }, host: string): string;
    keyPair(): { publicKey: KeyObject; privateKey: KeyObject };
}

const SECRET = "s3cret-value-9f8e7d";
const KEY_SECRET = "k-123-abcdef";
const SECRETS: InjectedHeader[] = [
    { host: "localhost", header: "Authorization", value: `Bearer ${SECRET}` },
    { host: "localhost", header: "X-Api-Key", value: KEY_SECRET }
];

const dir = mkdtempSync(join(tmpdir(), "polaris-netsecrets-"));
const scriptFile = join(dir, "proxy.js");
writeFileSync(scriptFile, EGRESS_PROXY_SCRIPT);
const minter = createRequire(import.meta.url)(scriptFile) as Minter;

const publicCa = minter.mintCa([]);
const rogueCa = minter.mintCa([]);
const serverKeys = minter.keyPair();
const serverKey = serverKeys.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const publicCaFile = join(dir, "public-ca.pem");
writeFileSync(publicCaFile, publicCa.cert);

const servers: (http.Server | https.Server)[] = [];
const seen = { bad: 0, wrongName: 0 };
const ports = { bound: 0, tunnel: 0, bad: 0, wrongName: 0, plain: 0 };

function echo(req: http.IncomingMessage, res: http.ServerResponse) {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ headers: req.headers, url: req.url, method: req.method, body }));
    });
}

async function listen(server: http.Server | https.Server): Promise<number> {
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return (server.address() as net.AddressInfo).port;
}

function freePort(): Promise<number> {
    return new Promise((resolve) => {
        const server = net.createServer();
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address() as net.AddressInfo;
            server.close(() => resolve(port));
        });
    });
}

interface Proxy {
    child: ChildProcess;
    port: number;
    output: () => string;
}

async function startProxy(policy: unknown, secrets: InjectedHeader[], state: string): Promise<Proxy> {
    const port = await freePort();
    let output = "";
    const child = spawn(process.execPath, [scriptFile], {
        env: {
            ...egressProxyEnv(policy, secrets),
            POLARIS_EGRESS_PORT: String(port),
            POLARIS_EGRESS_BIND: "127.0.0.1",
            POLARIS_EGRESS_STATE: state,
            NODE_EXTRA_CA_CERTS: publicCaFile,
            // Name resolution as CI's runners answer it: `localhost` gives its
            // IPv6 address first, which the test servers (IPv4) do not listen
            // on. The proxy has to try the next address rather than answer 502.
            NODE_OPTIONS: "--dns-result-order=ipv6first",
            PATH: process.env.PATH ?? ""
        },
        stdio: ["ignore", "pipe", "pipe"]
    });
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`the proxy did not start: ${output}`)), 10_000);
        const check = () => {
            if (output.includes("listening")) {
                clearTimeout(timer);
                resolve();
            }
        };
        child.stdout?.on("data", check);
        child.on("exit", (code) => reject(new Error(`the proxy exited with ${code}: ${output}`)));
    });
    return { child, port, output: () => output };
}

function stop(proxy: Proxy | undefined): Promise<void> {
    if (!proxy || proxy.child.exitCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
        proxy.child.once("exit", () => resolve());
        proxy.child.kill();
    });
}

function getText(port: number, path: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
        http.get({ host: "127.0.0.1", port, path }, (res) => {
            let body = "";
            res.on("data", (chunk) => (body += chunk));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        }).on("error", reject);
    });
}

interface Answer {
    status: number;
    headers: http.IncomingHttpHeaders;
    body: string;
    peer: X509Certificate | null;
}

/** An HTTP/1.1 response read whole off a connection the server closed. */
function readResponse(raw: Buffer): Omit<Answer, "peer"> {
    const split = raw.indexOf("\r\n\r\n");
    if (split < 0) throw new Error(`no complete response: ${JSON.stringify(raw.toString("latin1"))}`);
    const [statusLine = "", ...lines] = raw.subarray(0, split).toString("latin1").split("\r\n");
    const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(statusLine)?.[1] ?? 0);
    const headers: http.IncomingHttpHeaders = {};
    for (const line of lines) {
        const colon = line.indexOf(":");
        headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }
    let body = raw.subarray(split + 4);
    if (/chunked/i.test(String(headers["transfer-encoding"] ?? ""))) {
        const parts: Buffer[] = [];
        for (let at = 0; ; ) {
            const end = body.indexOf("\r\n", at);
            const size = parseInt(body.subarray(at, end).toString("latin1"), 16);
            if (!(size > 0)) break;
            parts.push(body.subarray(end + 2, end + 2 + size));
            at = end + 2 + size + 2;
        }
        body = Buffer.concat(parts);
    }
    return { status, headers, body: body.toString("utf8") };
}

/** A request the way a session's program makes one: CONNECT, then TLS
 *  inside the tunnel, trusting only `ca`. */
function through(
    proxy: Proxy,
    host: string,
    port: number,
    ca: string[],
    headers: Record<string, string | string[]> = {}
): Promise<Answer> {
    return new Promise((resolve, reject) => {
        const connect = http.request({ host: "127.0.0.1", port: proxy.port, method: "CONNECT", path: `${host}:${port}` });
        connect.on("connect", (response, socket) => {
            if (response.statusCode !== 200) {
                socket.destroy();
                resolve({ status: response.statusCode ?? 0, headers: response.headers, body: "", peer: null });
                return;
            }
            let peer: X509Certificate | null = null;
            const secure = tls.connect({ socket, host, servername: net.isIP(host) ? undefined : host, ca });
            secure.once("secureConnect", () => {
                const raw = secure.getPeerX509Certificate();
                peer = raw ?? null;
            });
            // The request is written by hand rather than through
            // https.request's createConnection: Node 22 drops a socket that
            // already holds unread bytes as a stale keep-alive one ("socket
            // hang up"), and the proxy's half of the handshake is often
            // waiting by the time it looks.
            let request = `GET /hello?x=1 HTTP/1.1\r\nhost: ${host}:${port}\r\nconnection: close\r\n`;
            for (const [name, value] of Object.entries(headers))
                for (const one of [value].flat()) request += `${name}: ${one}\r\n`;
            const chunks: Buffer[] = [];
            secure.on("data", (chunk: Buffer) => chunks.push(chunk));
            secure.on("end", () => {
                try {
                    resolve({ ...readResponse(Buffer.concat(chunks)), peer });
                } catch (error) {
                    reject(error);
                }
            });
            secure.on("error", reject);
            secure.write(`${request}\r\n`);
        });
        connect.on("error", reject);
        connect.end();
    });
}

let proxy: Proxy;
let proxyCa = "";
const state = join(dir, "state");

beforeAll(async () => {
    const leaf = (ca: { key: KeyObject; cert: string }, host: string) => ({ key: serverKey, cert: minter.mintLeaf(ca, serverKeys, host) });
    ports.bound = await listen(https.createServer(leaf(publicCa, "localhost"), echo));
    const bound = servers[servers.length - 1] as https.Server;
    bound.on("upgrade", (req, socket) => {
        socket.end(
            `HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nx-seen-authorization: ${req.headers.authorization ? "yes" : "no"}\r\n\r\n`
        );
    });
    ports.tunnel = await listen(https.createServer(leaf(publicCa, "127.0.0.1"), echo));
    ports.bad = await listen(
        https.createServer(leaf(rogueCa, "localhost"), (req, res) => {
            seen.bad += 1;
            echo(req, res);
        })
    );
    ports.wrongName = await listen(
        https.createServer(leaf(publicCa, "other.example"), (req, res) => {
            seen.wrongName += 1;
            echo(req, res);
        })
    );
    ports.plain = await listen(http.createServer(echo));
    proxy = await startProxy(
        {
            exact: [],
            suffixes: [],
            trusted: [
                `localhost:${ports.bound}`,
                `127.0.0.1:${ports.tunnel}`,
                `localhost:${ports.bad}`,
                `localhost:${ports.wrongName}`,
                `localhost:${ports.plain}`
            ]
        },
        SECRETS,
        state
    );
    const fetched = await getText(proxy.port, EGRESS_CA_PATH);
    expect(fetched.status).toBe(200);
    proxyCa = fetched.body;
}, 30_000);

afterAll(async () => {
    await stop(proxy);
    for (const server of servers) server.close();
});

describe("a bound host, through the proxy", () => {
    it("gets the secret's headers on every request", async () => {
        const answer = await through(proxy, "localhost", ports.bound, [proxyCa]);
        expect(answer.status).toBe(200);
        const seenHeaders = JSON.parse(answer.body).headers as Record<string, string>;
        expect(seenHeaders.authorization).toBe(`Bearer ${SECRET}`);
        expect(seenHeaders["x-api-key"]).toBe(KEY_SECRET);
        expect(seenHeaders.host).toBe(`localhost:${ports.bound}`);
        expect(JSON.parse(answer.body).url).toBe("/hello?x=1");
    });

    it("drops the value the client sent for a bound header, never forwarding it beside the secret", async () => {
        const answer = await through(proxy, "localhost", ports.bound, [proxyCa], {
            Authorization: "Bearer what-the-agent-typed",
            "x-api-key": "agent-key"
        });
        const seenHeaders = JSON.parse(answer.body).headers as Record<string, string>;
        expect(seenHeaders.authorization).toBe(`Bearer ${SECRET}`);
        expect(seenHeaders["x-api-key"]).toBe(KEY_SECRET);
        expect(answer.body).not.toContain("what-the-agent-typed");
        expect(answer.body).not.toContain("agent-key");
    });

    it("is answered with a certificate from the proxy's own authority, which nothing else trusts", async () => {
        const answer = await through(proxy, "localhost", ports.bound, [proxyCa]);
        const authority = new X509Certificate(proxyCa);
        expect(answer.peer?.checkIssued(authority)).toBe(true);
        expect(answer.peer?.checkHost("localhost")).toBe("localhost");
        // A client that trusts only the public authorities refuses it.
        await expect(through(proxy, "localhost", ports.bound, [publicCa.cert])).rejects.toThrow();
    });

    it("passes an upgrade on with the secret", async () => {
        const said = await new Promise<string>((resolve, reject) => {
            const connect = http.request({ host: "127.0.0.1", port: proxy.port, method: "CONNECT", path: `localhost:${ports.bound}` });
            connect.on("connect", (_response, socket) => {
                const secure = tls.connect({ socket, host: "localhost", servername: "localhost", ca: [proxyCa] }, () => {
                    secure.write(`GET /ws HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
                });
                let text = "";
                secure.on("data", (chunk) => {
                    text += chunk.toString();
                    if (text.includes("\r\n\r\n")) {
                        secure.destroy();
                        resolve(text);
                    }
                });
                secure.on("error", reject);
            });
            connect.on("error", reject);
            connect.end();
        });
        expect(said).toMatch(/^HTTP\/1\.1 101/);
        expect(said.toLowerCase()).toContain("x-seen-authorization: yes");
    });
});

describe("the real host's certificate", () => {
    it("is refused from another authority, and the secret is never sent", async () => {
        const answer = await through(proxy, "localhost", ports.bad, [proxyCa]);
        expect(answer.status).toBe(502);
        expect(answer.headers["x-polaris-egress"]).toBe("untrusted-certificate");
        expect(seen.bad).toBe(0);
    });

    it("is refused for another name, and the secret is never sent", async () => {
        const answer = await through(proxy, "localhost", ports.wrongName, [proxyCa]);
        expect(answer.status).toBe(502);
        expect(seen.wrongName).toBe(0);
    });
});

describe("every other host", () => {
    it("is tunneled untouched: the server's own certificate, the client's own headers", async () => {
        const answer = await through(proxy, "127.0.0.1", ports.tunnel, [publicCa.cert], { Authorization: "Bearer mine" });
        expect(answer.status).toBe(200);
        expect(answer.peer?.checkIssued(new X509Certificate(publicCa.cert))).toBe(true);
        const seenHeaders = JSON.parse(answer.body).headers as Record<string, string>;
        expect(seenHeaders.authorization).toBe("Bearer mine");
        expect(seenHeaders["x-api-key"]).toBeUndefined();
    });

    it("never gets a secret over plain HTTP, even the bound host", async () => {
        const answer = await new Promise<string>((resolve, reject) => {
            http.get(
                { host: "127.0.0.1", port: proxy.port, path: `http://localhost:${ports.plain}/`, headers: { host: `localhost:${ports.plain}` } },
                (res) => {
                    let body = "";
                    res.on("data", (chunk) => (body += chunk));
                    res.on("end", () => resolve(body));
                }
            ).on("error", reject);
        });
        expect(JSON.parse(answer).headers.authorization).toBeUndefined();
        expect(answer).not.toContain(SECRET);
    });
});

describe("the proxy's authority", () => {
    it("is a CA constrained to the bound hosts", () => {
        const authority = new X509Certificate(proxyCa);
        expect(authority.ca).toBe(true);
        // Name Constraints, 2.5.29.30, critical, permitting localhost only.
        const raw = authority.raw;
        expect(raw.includes(Buffer.from([0x06, 0x03, 0x55, 0x1d, 0x1e]))).toBe(true);
        expect(raw.includes(Buffer.from("localhost"))).toBe(true);
    });

    it("refuses to vouch for a host outside its constraints, even when signed by it", async () => {
        // The proxy's own authority, as a client would check it: a certificate
        // it signed for another name does not verify. Made here with the
        // helpers, from a fresh constrained authority, since the proxy's key
        // never leaves it.
        const constrained = minter.mintCa(["localhost"]);
        const outside = minter.mintLeaf(constrained, serverKeys, "example.com");
        const server = https.createServer({ key: serverKey, cert: outside }, echo);
        const port = await listen(server);
        await expect(
            new Promise((resolve, reject) => {
                const socket = tls.connect({ host: "127.0.0.1", port, servername: "example.com", ca: [constrained.cert], checkServerIdentity: () => undefined });
                socket.once("secureConnect", () => {
                    socket.destroy();
                    resolve("accepted");
                });
                socket.once("error", reject);
            })
        ).rejects.toThrow();
    });

    it("is kept across a restart, and made again for other hosts", async () => {
        const kept = readFileSync(join(state, "ca.pem"), "utf8");
        expect(kept).toBe(proxyCa);
        const again = await startProxy({ exact: [], suffixes: [], trusted: [] }, SECRETS, state);
        expect((await getText(again.port, EGRESS_CA_PATH)).body).toBe(proxyCa);
        await stop(again);
        const other = await startProxy({ exact: [], suffixes: [], trusted: [] }, [{ host: "api.example.com", header: "authorization", value: "x" }], state);
        expect((await getText(other.port, EGRESS_CA_PATH)).body).not.toBe(proxyCa);
        await stop(other);
        // Put back for nothing else: the first proxy keeps its own in memory.
    }, 20_000);

    it("is not published by a proxy that reads no host", async () => {
        const plainProxy = await startProxy({ exact: [], suffixes: [], trusted: [] }, [], join(dir, "state-none"));
        expect((await getText(plainProxy.port, EGRESS_CA_PATH)).status).toBe(404);
        await stop(plainProxy);
    }, 20_000);
});

describe("an open proxy (full network access with network secrets)", () => {
    it("reads the bound host and tunnels everything else, private addresses included", async () => {
        const open = await startProxy(null, SECRETS, join(dir, "state-open"));
        const ca = (await getText(open.port, EGRESS_CA_PATH)).body;
        const bound = await through(open, "localhost", ports.bound, [ca]);
        expect(JSON.parse(bound.body).headers.authorization).toBe(`Bearer ${SECRET}`);
        const other = await through(open, "127.0.0.1", ports.tunnel, [publicCa.cert]);
        expect(other.status).toBe(200);
        expect(JSON.parse(other.body).headers.authorization).toBeUndefined();
        expect(open.output()).not.toContain(SECRET);
        await stop(open);
    }, 20_000);
});

describe("the proxy's own output", () => {
    it("never carries a secret's value", () => {
        const said = proxy.output();
        expect(said).toContain("adds the secrets of 1 host(s): localhost");
        expect(said).not.toContain(SECRET);
        expect(said).not.toContain(KEY_SECRET);
    });
});

describe("the proxy's own authority", () => {
    it("vouches only for the bound hosts and for no IP address, and still issues a leaf they accept", async () => {
        const ca = minter.mintCa(["api.example.com"]);
        const der = Buffer.from(ca.cert.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, ""), "base64");
        // Excluded subtrees: every IPv4 address (0.0.0.0/0) and every IPv6 one (::/0).
        expect(der.includes(Buffer.concat([Buffer.from([0x87, 0x08]), Buffer.alloc(8)]))).toBe(true);
        expect(der.includes(Buffer.concat([Buffer.from([0x87, 0x20]), Buffer.alloc(32)]))).toBe(true);
        const { X509Certificate } = await import("node:crypto");
        const authority = new X509Certificate(ca.cert);
        expect(authority.ca).toBe(true);
        const leaf = new X509Certificate(minter.mintLeaf(ca, minter.keyPair(), "api.example.com"));
        expect(leaf.checkIssued(authority)).toBe(true);
        expect(leaf.checkHost("api.example.com")).toBe("api.example.com");
    });
});
