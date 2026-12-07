/**
 * Remote desktops: whether this Polaris reaches a computer, and when it does
 * not, why. The app's table (model/reach.ts) and the gateway's (which reports
 * every failed session) must agree, or the screen would explain a different
 * failure than the one the log recorded; a computer on a mesh VPN address the
 * server is not on is "on a private network", not "switched off". The gateway
 * reaches a computer through an SSH jump host with the path's sign-in fetched
 * by session, never from the ticket, and reports the reason before it closes.
 */

import net from "node:net";
import { PassThrough } from "node:stream";
import { TunnelError } from "@polaris/ssh";
import { WebSocket, WebSocketServer } from "ws";
import * as gw from "../../desktop-gateway.mjs";
import { afterEach, describe, expect, it } from "vitest";
import { signDesktopTicket, type DesktopTicketClaims } from "@/lib/remote-desktops-host";
import { classifyDial, lanAddress, meshAddress, reachFix, type DialResult } from "@polaris-app/remote-desktops/src/model/reach";

const SECRET = "test-auth-secret-for-remote-desktops";
const PATH = "0190b9f6-0000-7000-8000-0000000000f1";
const CLAIMS: DesktopTicketClaims = {
    sid: "0190b9f6-0000-7000-8000-000000000011",
    uid: "0190b9f6-0000-7000-8000-0000000000aa",
    cid: "0190b9f6-0000-7000-8000-0000000000c1",
    proto: "vnc",
    host: "100.101.1.2",
    port: 5900
};

const CASES: { result: DialResult; expected: string }[] = [
    { result: { host: "192.168.1.20", stage: "target", code: "ok" }, expected: "reachable" },
    { result: { host: "100.101.1.2", stage: "target", code: "ETIMEDOUT" }, expected: "privateNetwork" },
    { result: { host: "100.64.0.1", stage: "target", code: "EHOSTUNREACH" }, expected: "privateNetwork" },
    { result: { host: "100.100.10.20", stage: "target", code: "aborted" }, expected: "privateNetwork" },
    { result: { host: "fd7a:115c:a1e0::5", stage: "target", code: "ENETUNREACH" }, expected: "privateNetwork" },
    { result: { host: "office-pc.tail1234.ts.net", stage: "target", code: "ENOTFOUND" }, expected: "privateNetwork" },
    { result: { host: "192.168.1.20", stage: "target", code: "ETIMEDOUT" }, expected: "noAnswer" },
    { result: { host: "100.128.0.1", stage: "target", code: "ETIMEDOUT" }, expected: "noAnswer" },
    { result: { host: "192.168.1.20", stage: "target", code: "ECONNREFUSED" }, expected: "refused" },
    { result: { host: "pc.office.lan", stage: "target", code: "ENOTFOUND" }, expected: "unresolved" },
    { result: { host: "pc", stage: "jump", code: "login" }, expected: "jumpLogin" },
    { result: { host: "pc", stage: "jump", code: "identity" }, expected: "jumpIdentity" },
    { result: { host: "pc", stage: "jump", code: "unreachable" }, expected: "jumpUnreachable" },
    { result: { host: "pc", stage: "forward", code: "prohibited" }, expected: "jumpForward" },
    { result: { host: "pc", stage: "forward", code: "refused" }, expected: "refused" },
    { result: { host: "pc", stage: "forward", code: "failed" }, expected: "noAnswer" },
    { result: { host: "pc", stage: "target", code: "EREFUSED_TARGET" }, expected: "noAnswer" },
    { result: { host: "100.101.1.2", stage: "connector", code: "ECONNREFUSED" }, expected: "connectorDown" }
];

describe("why a computer is not reached", () => {
    it.each(CASES)("$result.host $result.stage $result.code -> $expected", ({ result, expected }) => {
        expect(classifyDial(result)).toBe(expected);
        // The gateway reports the same verdict the screen explains.
        expect(gw.dialVerdict(result)).toBe(expected);
    });

    it("tells mesh VPN addresses from office LAN addresses", () => {
        for (const host of ["100.64.0.1", "100.127.255.254", "fd7a:115c:a1e0:ab12::1", "pc.tail1234.ts.net"]) {
            expect(meshAddress(host)).toBe(true);
            expect(gw.meshAddress(host)).toBe(true);
        }
        for (const host of ["100.63.0.1", "100.128.0.1", "192.168.1.20", "10.0.0.5", "pc.office.lan"]) {
            expect(meshAddress(host)).toBe(false);
            expect(gw.meshAddress(host)).toBe(false);
        }
        expect(lanAddress("10.1.2.3")).toBe(true);
        expect(lanAddress("172.16.0.1")).toBe(true);
        expect(lanAddress("100.101.1.2")).toBe(false);
    });

    it("offers the button that fixes each problem", () => {
        expect(reachFix("privateNetwork")).toBe("choosePath");
        expect(reachFix("noAnswer")).toBe("choosePath");
        expect(reachFix("refused")).toBe("editComputer");
        expect(reachFix("jumpLogin")).toBe("editPath");
        expect(reachFix("networkOff")).toBe("editPath");
        expect(reachFix("connectorDown")).toBe("editPath");
        expect(reachFix("reachable")).toBe("none");
        expect(reachFix(null)).toBe("none");
    });
});

const closers: (() => void)[] = [];
afterEach(() => {
    while (closers.length) closers.pop()!();
});

/** The sidecar's part, with the jump host replaced by a stand-in. */
async function gateway(options: { via: object | null; tunnel: (...args: unknown[]) => Promise<unknown> }) {
    const events: Record<string, unknown>[] = [];
    const asked: unknown[] = [];
    const desktops = gw.createDesktopGateway({
        key: gw.ticketKey(SECRET),
        live: new Map(),
        report: async (event: Record<string, unknown>) => void events.push(event),
        resolve: async (host: string) => (host === "bastion.example.test" ? "203.0.113.7" : host),
        connect: async () => {
            throw Object.assign(new Error("connect timed out"), { code: "ETIMEDOUT" });
        },
        fetchVia: async (claims: unknown) => {
            asked.push(claims);
            return options.via;
        },
        tunnel: options.tunnel
    });
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1", handleProtocols: (protocols) => [...protocols][0] ?? false });
    await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
    closers.push(() => wss.close());
    wss.on("connection", (ws, req) => void desktops.acceptVnc(ws, req));
    return { url: `ws://127.0.0.1:${(wss.address() as net.AddressInfo).port}`, events, asked, desktops };
}

function closed(ws: WebSocket): Promise<number> {
    return new Promise((resolve) => ws.once("close", (code) => resolve(code)));
}

const VIA = { host: "bastion.example.test", port: 22, username: "jump", password: "fixture-password", hostKeys: ["AAAAfixturekey"] };

describe("the gateway, through a network path", () => {
    it("reports why a direct dial failed before it closes: a mesh address is a private network", async () => {
        const { url, events } = await gateway({ via: null, tunnel: async () => new PassThrough() });
        const ws = new WebSocket(`${url}/vnc`, [signDesktopTicket(CLAIMS, SECRET)]);
        expect(await closed(ws)).toBe(4004);
        expect(events).toContainEqual({ sid: CLAIMS.sid, event: "unreachable", reason: "privateNetwork" });
    });

    it("asks the dashboard for the path's sign-in by session and dials the jump host it names, pinned", async () => {
        const opened: unknown[] = [];
        const { url, events, asked } = await gateway({
            via: VIA,
            tunnel: async (...args: unknown[]) => {
                opened.push(args);
                const stream = new PassThrough();
                setTimeout(() => stream.end(), 20);
                return stream;
            }
        });
        const ws = new WebSocket(`${url}/vnc`, [signDesktopTicket({ ...CLAIMS, sid: "0190b9f6-0000-7000-8000-000000000012", via: PATH }, SECRET)]);
        await closed(ws);
        expect(asked[0]).toMatchObject({ sid: "0190b9f6-0000-7000-8000-000000000012", via: PATH });
        const [options, host, port] = opened[0] as [Record<string, unknown>, string, number];
        expect(options).toMatchObject({ host: "203.0.113.7", port: 22, username: "jump", pinnedHostKey: ["AAAAfixturekey"] });
        expect(options.auth).toEqual({ method: "password", password: "fixture-password" });
        expect([host, port]).toEqual(["100.101.1.2", 5900]);
        expect(events[0]).toMatchObject({ event: "connected" });
    });

    it("says the jump host refused its sign-in, and that a path it cannot open is off", async () => {
        const refused = await gateway({
            via: VIA,
            tunnel: async () => {
                throw new TunnelError({ stage: "jump", code: "login" });
            }
        });
        const ws = new WebSocket(`${refused.url}/vnc`, [signDesktopTicket({ ...CLAIMS, sid: "0190b9f6-0000-7000-8000-000000000013", via: PATH }, SECRET)]);
        expect(await closed(ws)).toBe(4004);
        expect(refused.events).toContainEqual({ sid: "0190b9f6-0000-7000-8000-000000000013", event: "unreachable", reason: "jumpLogin" });

        const off = await gateway({ via: null, tunnel: async () => new PassThrough() });
        const again = new WebSocket(`${off.url}/vnc`, [signDesktopTicket({ ...CLAIMS, sid: "0190b9f6-0000-7000-8000-000000000014", via: PATH }, SECRET)]);
        expect(await closed(again)).toBe(4004);
        expect(off.events).toContainEqual({ sid: "0190b9f6-0000-7000-8000-000000000014", event: "unreachable", reason: "networkOff" });
    });

    it("never dials a literal loopback computer through a jump host, and probes the way a session would", async () => {
        let tunnels = 0;
        const { desktops } = await gateway({
            via: VIA,
            tunnel: async () => {
                tunnels += 1;
                return new PassThrough();
            }
        });
        expect(await desktops.probe({ host: "127.0.0.1", port: 3389, via: VIA })).toMatchObject({ reason: "noAnswer" });
        expect(tunnels).toBe(0);
        expect(await desktops.probe({ host: "10.0.0.5", port: 3389, via: VIA })).toMatchObject({ reason: "reachable" });
        expect(await desktops.probe({ host: "100.101.1.2", port: 3389, via: null })).toMatchObject({ reason: "privateNetwork" });
    });

    it("refuses a ticket whose path is not an id", () => {
        const token = signDesktopTicket({ ...CLAIMS, via: "../../etc" } as DesktopTicketClaims, SECRET);
        expect(gw.verifyTicket(token, gw.ticketKey(SECRET))).toBeNull();
    });
});
