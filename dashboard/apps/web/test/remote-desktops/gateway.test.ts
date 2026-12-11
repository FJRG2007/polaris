/**
 * The remote desktop gateway (desktop-gateway.mjs): it connects only where a
 * ticket the dashboard signed says, once, for a minute; it never dials this
 * box's own addresses; and it speaks RDCleanPath the way IronRDP's web client
 * does. The flows run against real local sockets: a fake VNC server behind the
 * byte relay, and a fake RDP server (X.224 confirm, then TLS) behind the
 * RDCleanPath handshake.
 */

import net from "node:net";
import tls from "node:tls";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { WebSocket, WebSocketServer } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { desktopProbeTargets, signDesktopTicket, type DesktopTicketClaims } from "@/lib/remote-desktops-host";
import * as gw from "../../desktop-gateway.mjs";

const SECRET = "test-auth-secret-for-remote-desktops";
const CLAIMS: DesktopTicketClaims = {
    sid: "0190b9f6-0000-7000-8000-000000000001",
    uid: "0190b9f6-0000-7000-8000-0000000000aa",
    cid: "0190b9f6-0000-7000-8000-0000000000c1",
    proto: "rdp",
    host: "192.168.1.20",
    port: 3389
};

describe("tickets", () => {
    it("verifies what the dashboard signs, with the same key derivation", () => {
        const token = signDesktopTicket(CLAIMS, SECRET);
        expect(gw.verifyTicket(token, gw.ticketKey(SECRET))).toMatchObject({ ...CLAIMS, v: 1 });
    });

    it("refuses another secret, an empty one, a changed claim, an expired ticket and an overlong one", () => {
        const now = Date.now();
        const token = signDesktopTicket(CLAIMS, SECRET, now);
        expect(gw.verifyTicket(token, gw.ticketKey("other-secret"))).toBeNull();
        expect(gw.ticketKey("")).toBeNull();
        expect(gw.verifyTicket(token, [gw.ticketKey("other-secret"), null, gw.ticketKey(SECRET)])).toMatchObject(CLAIMS);
        expect(gw.verifyTicket(token, [gw.ticketKey("other-secret"), null])).toBeNull();
        expect(gw.verifyTicket(token, [])).toBeNull();
        expect(gw.verifyTicket(signDesktopTicket(CLAIMS, "", now), gw.ticketKey(""))).toBeNull();
        const [body, mac] = token.split(".");
        const changed = Buffer.from(
            JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), host: "10.0.0.9" })
        ).toString("base64url");
        expect(gw.verifyTicket(`${changed}.${mac}`, gw.ticketKey(SECRET))).toBeNull();
        expect(gw.verifyTicket(token, gw.ticketKey(SECRET), now + 61_000)).toBeNull();
        // Signed with a validity far beyond what a ticket may carry.
        expect(gw.verifyTicket(signDesktopTicket(CLAIMS, SECRET, now + 600_000), gw.ticketKey(SECRET), now)).toBeNull();
        expect(gw.verifyTicket("", gw.ticketKey(SECRET))).toBeNull();
        expect(gw.verifyTicket("a.b.c", gw.ticketKey(SECRET))).toBeNull();
    });

    it("is spent on first use", () => {
        const spent = gw.createSpentSet();
        const claims = gw.verifyTicket(signDesktopTicket(CLAIMS, SECRET), gw.ticketKey(SECRET))!;
        expect(spent.spend(claims)).toBe(true);
        expect(spent.spend(claims)).toBe(false);
    });
});

describe("where a Check is asked", () => {
    it("asks the gateway container first with its own key, then the dashboard's gateway", () => {
        expect(desktopProbeTargets({ POLARIS_AUTH_SECRET: "auth" }, "volume-key")).toEqual([
            { url: "http://desktop-gateway:3002/desktop/probe", key: "volume-key" },
            { url: "http://127.0.0.1:3001/desktop/probe", key: "auth" }
        ]);
    });

    it("asks only the dashboard's gateway when there is no shared key", () => {
        expect(desktopProbeTargets({ POLARIS_WS_PORT: "4001", POLARIS_AUTH_SECRET: "auth" }, null)).toEqual([
            { url: "http://127.0.0.1:4001/desktop/probe", key: "auth" }
        ]);
    });

    it("follows an overridden gateway address, without a doubled slash", () => {
        expect(desktopProbeTargets({ POLARIS_DESKTOP_GATEWAY_URL: "http://gw:9000/" }, "k")[0].url).toBe("http://gw:9000/desktop/probe");
    });
});

describe("addresses", () => {
    it.each([
        ["127.0.0.1", "loopback"],
        ["127.10.0.3", "loopback"],
        ["::1", "loopback"],
        ["0.0.0.0", "unspecified"],
        ["169.254.169.254", "link-local"],
        ["fe80::1", "link-local"],
        ["224.0.0.1", "multicast"],
        ["::ffff:127.0.0.1", "loopback"],
        ["not-an-ip", "invalid"]
    ])("refuses %s", (ip, why) => {
        expect(gw.refusedAddress(ip)).toBe(why);
    });

    it.each(["192.168.1.20", "10.8.0.5", "172.16.4.2", "100.64.1.1", "203.0.113.7", "fd00::12"])("allows %s", (ip) => {
        expect(gw.refusedAddress(ip)).toBeNull();
    });
});

/** An RDCleanPath request as IronRDP's client builds it: version, destination, proxy auth, X.224. */
function request(fields: { token?: string; x224?: Buffer; destination?: string; version?: number }): Buffer {
    const len = (n: number) => (n < 0x80 ? Buffer.from([n]) : Buffer.from([0x82, n >> 8, n & 0xff]));
    const tlv = (tag: number, body: Buffer) => Buffer.concat([Buffer.from([tag]), len(body.length), body]);
    const int = (n: number) => tlv(0x02, Buffer.from([n >> 8, n & 0xff]));
    const parts = [tlv(0xa0, int(fields.version ?? gw.RDCLEANPATH_VERSION))];
    if (fields.destination) parts.push(tlv(0xa2, tlv(0x0c, Buffer.from(fields.destination))));
    if (fields.token) parts.push(tlv(0xa3, tlv(0x0c, Buffer.from(fields.token))));
    if (fields.x224) parts.push(tlv(0xa6, tlv(0x04, fields.x224)));
    return tlv(0x30, Buffer.concat(parts));
}

describe("RDCleanPath encoding", () => {
    it("reads a request and knows when it is whole", () => {
        const x224 = Buffer.from("030000130ee000000000000100080003000000", "hex");
        const pdu = request({ token: "t.k", x224, destination: "pc:3389" });
        expect(gw.pduLength(pdu.subarray(0, 1))).toBeNull();
        expect(gw.pduLength(pdu)).toBe(pdu.length);
        const fields = gw.decodeRequest(pdu);
        expect(fields).toMatchObject({ version: gw.RDCLEANPATH_VERSION, proxyAuth: "t.k", destination: "pc:3389" });
        expect(fields.x224.equals(x224)).toBe(true);
        expect(() => gw.decodeRequest(request({ token: "t", version: 3389 }))).toThrow();
    });

    it("writes a response and an error that DER readers accept", () => {
        const response = gw.encodeResponse({ x224: Buffer.from([3, 0, 0, 4]), certChain: [Buffer.from([1, 2]), Buffer.alloc(300, 7)], serverAddr: "10.0.0.2:3389" });
        expect(gw.pduLength(response)).toBe(response.length);
        expect(response[0]).toBe(0x30);
        const error = gw.encodeError({ wsa: 10061 });
        expect(gw.pduLength(error)).toBe(error.length);
        // [0] version 3390, then [1] error { [0] 1, [2] 10061 }
        expect(error.toString("hex")).toBe("3015a00402020d3ea10d300ba003020101a2040202274d");
    });
});

// ---------------------------------------------------------------------------
// Flows over real sockets
// ---------------------------------------------------------------------------

const closers: (() => void)[] = [];
afterEach(() => {
    while (closers.length) closers.pop()!();
});

async function listen(server: net.Server): Promise<number> {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => server.close());
    return (server.address() as net.AddressInfo).port;
}

/** The sidecar's part, with the dial pointed at a local fake computer. */
async function gateway(computerPort: number) {
    const events: { sid: string; event: string }[] = [];
    const live = new Map();
    const desktops = gw.createDesktopGateway({
        key: gw.ticketKey(SECRET),
        live,
        report: async (event: { sid: string; event: string }) => void events.push(event),
        // Tests dial loopback, which the real resolver refuses.
        resolve: async () => "127.0.0.1",
        connect: (ip: string) =>
            new Promise<net.Socket>((resolve, reject) => {
                const socket = net.connect({ host: ip, port: computerPort });
                socket.once("connect", () => resolve(socket));
                socket.once("error", reject);
            })
    });
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1", handleProtocols: (protocols) => [...protocols][0] ?? false });
    await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
    closers.push(() => wss.close());
    wss.on("connection", (ws, req) => (req.url === "/vnc" ? void desktops.acceptVnc(ws, req) : desktops.acceptRdp(ws)));
    return { url: `ws://127.0.0.1:${(wss.address() as net.AddressInfo).port}`, events, live };
}

function nextMessage(ws: WebSocket): Promise<Buffer> {
    return new Promise((resolve) => ws.once("message", (data) => resolve(data as Buffer)));
}

function closed(ws: WebSocket): Promise<number> {
    return new Promise((resolve) => ws.once("close", (code) => resolve(code)));
}

describe("VNC relay", () => {
    it("carries bytes both ways for a valid ticket, once, and logs the session", async () => {
        const computer = net.createServer((socket) => {
            socket.write("RFB 003.008\n");
            socket.on("data", (chunk) => socket.write(Buffer.concat([Buffer.from("echo:"), chunk])));
        });
        const { url, events, live } = await gateway(await listen(computer));
        const token = signDesktopTicket({ ...CLAIMS, proto: "vnc", port: 5900 }, SECRET);

        const ws = new WebSocket(`${url}/vnc`, [token]);
        expect((await nextMessage(ws)).toString()).toBe("RFB 003.008\n");
        ws.send(Buffer.from("hi"));
        expect((await nextMessage(ws)).toString()).toBe("echo:hi");
        expect(live.size).toBe(1);
        ws.close();
        await closed(ws);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(events.map((event) => event.event)).toEqual(["connected", "ended"]);

        // The same ticket a second time is refused before anything is dialed.
        const again = new WebSocket(`${url}/vnc`, [token]);
        expect(await closed(again)).toBe(4001);
    });

    it("refuses an RDP ticket on the VNC path and a forged one", async () => {
        const { url } = await gateway(await listen(net.createServer()));
        const rdp = new WebSocket(`${url}/vnc`, [signDesktopTicket(CLAIMS, SECRET)]);
        expect(await closed(rdp)).toBe(4001);
        const forged = new WebSocket(`${url}/vnc`, [signDesktopTicket({ ...CLAIMS, proto: "vnc" }, "guessed-secret")]);
        expect(await closed(forged)).toBe(4001);
    });

    it("says the computer is unreachable when nothing answers", async () => {
        const probe = net.createServer();
        const port = await listen(probe);
        probe.close();
        const { url, events } = await gateway(port);
        const ws = new WebSocket(`${url}/vnc`, [signDesktopTicket({ ...CLAIMS, sid: "0190b9f6-0000-7000-8000-000000000002", proto: "vnc" }, SECRET)]);
        expect(await closed(ws)).toBe(4004);
        expect(events.at(-1)?.event).toBe("unreachable");
    });
});

describe("RDP over RDCleanPath", () => {
    it("forwards the X.224 exchange, does the computer's TLS and answers with its certificate", async () => {
        const fixtures = join(import.meta.dirname, "fixtures");
        const cert = readFileSync(join(fixtures, "test-computer.crt"));
        const key = readFileSync(join(fixtures, "test-computer.key"));
        const confirm = Buffer.from("030000130ed000001234000200080001000000", "hex");
        let sawRequest = Buffer.alloc(0);
        const computer = net.createServer((raw) => {
            raw.once("data", (chunk) => {
                sawRequest = chunk;
                raw.write(confirm);
                const secure = new tls.TLSSocket(raw, { isServer: true, cert, key });
                secure.on("data", (data) => secure.write(Buffer.concat([Buffer.from("tls:"), data])));
            });
        });
        const { url, events } = await gateway(await listen(computer));
        const x224 = Buffer.from("030000130ee000000000000100080003000000", "hex");
        const ws = new WebSocket(`${url}/rdp`);
        await new Promise((resolve) => ws.once("open", resolve));
        // IronRDP's client sends a destination of its own; the gateway ignores it.
        ws.send(request({ token: signDesktopTicket({ ...CLAIMS, sid: "0190b9f6-0000-7000-8000-000000000003" }, SECRET), x224, destination: "elsewhere:3389" }));
        const answer = await nextMessage(ws);
        expect(sawRequest.equals(x224)).toBe(true);
        expect(gw.pduLength(answer)).toBe(answer.length);
        expect(answer.includes(confirm)).toBe(true);
        const certDer = Buffer.from(cert.toString().replace(/-----[^-]+-----|\s/g, ""), "base64");
        expect(answer.includes(certDer)).toBe(true);
        expect(answer.includes(Buffer.from("127.0.0.1:3389"))).toBe(true);
        // After the handshake the socket carries the TLS session's plaintext.
        ws.send(Buffer.from("credssp"));
        expect((await nextMessage(ws)).toString()).toBe("tls:credssp");
        ws.close();
        await closed(ws);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(events.map((event) => event.event)).toEqual(["connected", "ended"]);
    });

    it("answers an RDCleanPath error for a bad ticket and for an unreachable computer", async () => {
        const probe = net.createServer();
        const port = await listen(probe);
        probe.close();
        const { url } = await gateway(port);

        const bad = new WebSocket(`${url}/rdp`);
        await new Promise((resolve) => bad.once("open", resolve));
        bad.send(request({ token: "forged.ticket", x224: Buffer.from([3, 0, 0, 4]) }));
        const refusal = await nextMessage(bad);
        expect(refusal.equals(gw.encodeError({ httpStatus: 403 }))).toBe(true);
        expect(await closed(bad)).toBe(4001);

        const off = new WebSocket(`${url}/rdp`);
        await new Promise((resolve) => off.once("open", resolve));
        off.send(request({ token: signDesktopTicket({ ...CLAIMS, sid: "0190b9f6-0000-7000-8000-000000000004" }, SECRET), x224: Buffer.from([3, 0, 0, 4]) }));
        const unreachable = await nextMessage(off);
        expect(unreachable.equals(gw.encodeError({ wsa: 10061 }))).toBe(true);
        expect(await closed(off)).toBe(4004);
    });
});

describe("RDP over RDCleanPath, an old computer", () => {
    const fixtures = join(import.meta.dirname, "fixtures");
    const cert = readFileSync(join(fixtures, "test-computer.crt"));
    const key = readFileSync(join(fixtures, "test-computer.key"));
    const confirm = Buffer.from("030000130ed000001234000200080001000000", "hex");
    function oldComputer() {
        return net.createServer((raw) => {
            raw.once("data", () => {
                raw.write(confirm);
                const secure = new tls.TLSSocket(raw, { isServer: true, cert, key, minVersion: "TLSv1", maxVersion: "TLSv1", ciphers: "ALL:@SECLEVEL=0" });
                secure.on("error", () => raw.destroy());
                secure.on("data", (data) => secure.write(data));
            });
        });
    }
    it("through the gateway, an old computer connects and the screen is not told remote desktop is off", async () => {
        const { url } = await gateway(await listen(oldComputer()));
        const ws = new WebSocket(`${url}/rdp`);
        await new Promise((resolve) => ws.once("open", resolve));
        ws.send(request({ token: signDesktopTicket({ ...CLAIMS, sid: "0190b9f6-0000-7000-8000-000000000007" }, SECRET), x224: Buffer.from("030000130ee000000000000100080003000000", "hex") }));
        const answer = await nextMessage(ws);
        expect(answer.includes(confirm)).toBe(true);
        ws.close();
        await closed(ws);
    });
});
