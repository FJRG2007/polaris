import net from "node:net";
import { WebSocket } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { open, probe } from "@/main/remote-desktop-gateway";
import { hostPort, probeFailure, remoteDesktopTarget, TICKET_TTL_MS, TicketStore } from "@/shared/remote-desktop";

const ORIGIN = "https://polaris.example.com";
const TARGET = { protocol: "vnc", host: "100.100.1.2", port: 5900 } as const;

const servers: net.Server[] = [];
afterEach(() => {
    for (const server of servers.splice(0)) server.close();
});

/** A TCP server on loopback that echoes what it receives, prefixed, as a stand-in VNC server. */
function echoServer(): Promise<number> {
    return new Promise((resolve) => {
        const server = net.createServer((socket) => {
            socket.on("error", () => socket.destroy());
            socket.write("RFB 003.008\n");
            socket.on("data", (chunk) => socket.write(Buffer.concat([Buffer.from("echo:"), chunk])));
        });
        servers.push(server);
        server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port));
    });
}

function closedPort(): Promise<number> {
    return new Promise((resolve) => {
        const server = net.createServer();
        server.listen(0, "127.0.0.1", () => {
            const port = (server.address() as net.AddressInfo).port;
            server.close(() => resolve(port));
        });
    });
}

describe("remoteDesktopTarget", () => {
    it("takes a host name or address and a port", () => {
        expect(remoteDesktopTarget.parse({ protocol: "rdp", host: " desk.example.com ", port: 3389 }).host).toBe("desk.example.com");
        expect(remoteDesktopTarget.safeParse({ protocol: "vnc", host: "fd7a:115c:a1e0::1", port: 5900 }).success).toBe(true);
    });

    it("refuses a URL, credentials, whitespace, a bad port or another protocol", () => {
        for (const target of [
            { protocol: "rdp", host: "http://desk", port: 3389 },
            { protocol: "rdp", host: "user@desk", port: 3389 },
            { protocol: "rdp", host: "desk host", port: 3389 },
            { protocol: "rdp", host: "", port: 3389 },
            { protocol: "rdp", host: "desk", port: 0 },
            { protocol: "rdp", host: "desk", port: 70000 },
            { protocol: "ssh", host: "desk", port: 22 }
        ]) {
            expect(remoteDesktopTarget.safeParse(target).success).toBe(false);
        }
    });
});

describe("probeFailure and hostPort", () => {
    it("names what a failed dial means", () => {
        expect(probeFailure({ code: "ECONNREFUSED" })).toBe("refused");
        expect(probeFailure({ code: "ETIMEDOUT" })).toBe("timeout");
        expect(probeFailure({ code: "ENOTFOUND" })).toBe("unresolved");
        expect(probeFailure({ code: "EHOSTUNREACH" })).toBe("unreachable");
        expect(probeFailure(null)).toBe("unreachable");
    });

    it("brackets an IPv6 address", () => {
        expect(hostPort({ host: "100.100.1.2", port: 3389 })).toBe("100.100.1.2:3389");
        expect(hostPort({ host: "fd7a::1", port: 3389 })).toBe("[fd7a::1]:3389");
    });
});

describe("TicketStore", () => {
    it("redeems a ticket once, for its protocol and origin only", () => {
        const store = new TicketStore();
        store.issue("a", TARGET, ORIGIN);
        expect(store.redeem("a", "vnc", ORIGIN)).toEqual(TARGET);
        expect(store.redeem("a", "vnc", ORIGIN)).toBeNull();
        store.issue("b", TARGET, ORIGIN);
        expect(store.redeem("b", "vnc", "https://evil.test")).toBeNull();
        expect(store.redeem("b", "vnc", ORIGIN)).toBeNull();
        store.issue("c", TARGET, ORIGIN);
        expect(store.redeem("c", "rdp", ORIGIN)).toBeNull();
        expect(store.redeem(undefined, "vnc", ORIGIN)).toBeNull();
        expect(store.redeem("unknown", "vnc", ORIGIN)).toBeNull();
    });

    it("lets a ticket expire", () => {
        let now = 1000;
        const store = new TicketStore(() => now);
        store.issue("a", TARGET, ORIGIN);
        now += TICKET_TTL_MS;
        expect(store.redeem("a", "vnc", ORIGIN)).toBeNull();
    });

    it("drops the oldest ticket when full", () => {
        const store = new TicketStore();
        for (let i = 0; i < 33; i++) store.issue(`t${i}`, TARGET, ORIGIN);
        expect(store.redeem("t0", "vnc", ORIGIN)).toBeNull();
        expect(store.redeem("t32", "vnc", ORIGIN)).toEqual(TARGET);
    });
});

describe("probe", () => {
    it("reports a listening port as reachable and a closed one as refused", async () => {
        const port = await echoServer();
        const up = await probe({ protocol: "vnc", host: "127.0.0.1", port });
        expect(up.reachable).toBe(true);
        expect(await probe({ protocol: "vnc", host: "127.0.0.1", port: await closedPort() })).toEqual({ reachable: false, reason: "refused" });
    });
});

describe("the loopback gateway", () => {
    function connect(url: string, token: string, origin?: string): WebSocket {
        return new WebSocket(url, [token], origin ? { origin } : {});
    }

    it("relays a VNC session to the ticket's computer, both ways", async () => {
        const port = await echoServer();
        const opened = await open({ protocol: "vnc", host: "127.0.0.1", port }, ORIGIN);
        if (!opened.ok) throw new Error("not opened");
        expect(opened.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/vnc$/);
        const ws = connect(opened.url, opened.token, ORIGIN);
        const received: string[] = [];
        await new Promise<void>((resolve, reject) => {
            ws.on("error", reject);
            ws.on("message", (data) => {
                received.push(data.toString());
                if (received.length === 1) ws.send(Buffer.from("hello"));
                else resolve();
            });
        });
        expect(received).toEqual(["RFB 003.008\n", "echo:hello"]);
        ws.close();
    });

    it("refuses a ticket used twice, or from another origin", async () => {
        const port = await echoServer();
        const opened = await open({ protocol: "vnc", host: "127.0.0.1", port }, ORIGIN);
        if (!opened.ok) throw new Error("not opened");
        const other = connect(opened.url, opened.token, "https://evil.test");
        expect(await new Promise((resolve) => other.on("close", resolve))).toBe(4001);
        const late = connect(opened.url, opened.token, ORIGIN);
        expect(await new Promise((resolve) => late.on("close", resolve))).toBe(4001);
    });

    it("refuses a connection with no origin before the upgrade", async () => {
        const port = await echoServer();
        const opened = await open({ protocol: "vnc", host: "127.0.0.1", port }, ORIGIN);
        if (!opened.ok) throw new Error("not opened");
        const ws = connect(opened.url, opened.token);
        await new Promise<void>((resolve) => ws.on("error", () => resolve()));
    });
});
