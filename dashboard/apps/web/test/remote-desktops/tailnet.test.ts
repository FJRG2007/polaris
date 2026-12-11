/**
 * Remote desktops: a Tailscale or Headscale network path. Its connector runs
 * only where it can be kept private - the full edition, beside a daemon that
 * makes sealed networks - and then only on a sealed network the dashboard
 * alone shares and a names network it is alone on, with no published port, no
 * device and no capability. The gateway reaches a computer through it over
 * SOCKS5, keeps every byte that follows the reply, and tells a connector that
 * is not there apart from a computer that does not answer.
 */

import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/deploy/ports-hostd", () => ({ HostdPorts: class {} }));
vi.mock("@polaris/config", () => ({
    getCapabilities: () => ({ deploy: true, privateNetworks: true, sealedNetworks: true })
}));

const tailnet = await import("@/lib/remote-desktops-tailnet");
const gw = await import("../../desktop-gateway.mjs");

const PATH = "0190b9f6-0000-7000-8000-0000000000f1";

describe("the connector's place on the machine", () => {
    it("runs only in the full edition, beside a daemon that makes sealed networks", () => {
        expect(tailnet.tailnetSupportOf({ deploy: false, privateNetworks: false })).toBe("limited");
        expect(tailnet.tailnetSupportOf({ deploy: true, privateNetworks: true })).toBe("update");
        expect(
            tailnet.tailnetSupportOf({ deploy: true, privateNetworks: false, sealedNetworks: true })
        ).toBe("update");
        expect(
            tailnet.tailnetSupportOf({ deploy: true, privateNetworks: true, sealedNetworks: true })
        ).toBe("ready");
    });

    it("is on a sealed network and a names network of its own, and nothing else", () => {
        const names = tailnet.connectorNames(PATH);
        // The daemon's own shapes: `i` is created --internal with only the dashboard
        // and the desktop gateway attached; `p` never gets Polaris's own containers.
        expect(names.sealed).toMatch(/^polaris-net-i[0-9a-f]{10}$/);
        expect(names.egress).toMatch(/^polaris-net-p[0-9a-f]{10}$/);
        const spec = tailnet.connectorSpec(PATH, {
            loginServer: null,
            authKey: null,
            hostname: "polaris-office"
        });
        expect(spec.networks).toEqual([names.sealed, names.egress]);
        const [service] = spec.services;
        expect(service!.networks).toEqual([names.sealed, names.egress]);
        expect(service!.ports).toEqual([]);
        expect(service!.networkMode).toBeUndefined();
        expect(service!.devices ?? []).toEqual([]);
        expect(service!.env).toMatchObject({
            TS_USERSPACE: "true",
            TS_SOCKS5_SERVER: ":1055",
            TS_AUTH_ONCE: "true",
            TS_EXTRA_ARGS: "--accept-routes"
        });
        expect(service!.env.TS_AUTHKEY).toBeUndefined();
        expect(service!.pullPolicy).toBe("always");
        expect(
            tailnet.connectorSpec(
                PATH,
                { loginServer: null, authKey: null, hostname: "polaris-office" },
                "missing"
            ).services[0]!.pullPolicy
        ).toBe("missing");
        expect(tailnet.connectorNames("another-path").service).not.toBe(names.service);
    });

    it("signs in at the path's control server with its key when one was saved", () => {
        const spec = tailnet.connectorSpec(PATH, {
            loginServer: "https://headscale.example.test",
            authKey: "tskey-auth-fixture0000000000",
            hostname: "polaris-office"
        });
        expect(spec.services[0]!.env).toMatchObject({
            TS_AUTHKEY: "tskey-auth-fixture0000000000",
            TS_EXTRA_ARGS: "--accept-routes --login-server=https://headscale.example.test",
            TS_HOSTNAME: "polaris-office"
        });
        for (const value of Object.values(spec.services[0]!.env))
            expect(value).not.toMatch(/[\u0000-\u001f]/);
    });

    it("takes a tailnet machine name from the path's name", () => {
        expect(tailnet.connectorHostname("Office VPN (Madrid)")).toBe("polaris-office-vpn-madrid");
        expect(tailnet.connectorHostname("!!!")).toBe("polaris-desktops");
    });

    it("hands on a login link only on the expected host, over https", () => {
        const status = (url: string) =>
            JSON.stringify({ BackendState: "NeedsLogin", AuthURL: url });
        expect(
            tailnet.connectorLoginUrl(status("https://login.tailscale.com/a/abc123"), null)
        ).toBe("https://login.tailscale.com/a/abc123");
        expect(
            tailnet.connectorLoginUrl(
                status("https://headscale.example.test/register/nodekey"),
                "https://headscale.example.test"
            )
        ).toBe("https://headscale.example.test/register/nodekey");
        expect(
            tailnet.connectorLoginUrl(status("https://evil.example.test/a/abc"), null)
        ).toBeNull();
        expect(
            tailnet.connectorLoginUrl(status("http://login.tailscale.com/a/abc"), null)
        ).toBeNull();
        expect(tailnet.connectorLoginUrl("not json", null)).toBeNull();
    });
});

const closers: (() => void)[] = [];
afterEach(() => {
    while (closers.length) closers.pop()!();
});

/** A stand-in connector: answers the SOCKS5 handshake with `reply`, records the request, then echoes. */
async function fakeConnector(reply: number): Promise<{ port: number; requests: Buffer[] }> {
    const requests: Buffer[] = [];
    const server = net.createServer((socket) => {
        let step = 0;
        socket.on("data", (chunk) => {
            if (step === 0) {
                step = 1;
                socket.write(Buffer.from([5, 0]));
                return;
            }
            if (step === 1) {
                step = 2;
                requests.push(chunk);
                // The reply and the computer's first bytes in one write: none may be lost.
                socket.write(
                    Buffer.concat([
                        Buffer.from([5, reply, 0, 1, 0, 0, 0, 0, 0, 0]),
                        reply === 0 ? Buffer.from("RFB 003.008\n") : Buffer.alloc(0)
                    ])
                );
                if (reply !== 0) socket.end();
                return;
            }
            socket.write(chunk);
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    closers.push(() => server.close());
    return { port: (server.address() as net.AddressInfo).port, requests };
}

function gateway(connect?: (ip: string, port: number) => Promise<net.Socket>) {
    return gw.createDesktopGateway({
        key: gw.ticketKey("test-auth-secret-for-remote-desktops"),
        live: new Map(),
        report: async () => undefined,
        resolve: async (host: string) => (host.startsWith("polaris-rdnet-") ? "127.0.0.1" : host),
        ...(connect ? { connect } : {})
    });
}

describe("the gateway, through a tailnet connector", () => {
    it("asks the connector for the computer by address, or by name for the tailnet to resolve", () => {
        expect([...gw.socksConnectRequest("100.101.1.2", 3389)]).toEqual([
            5, 1, 0, 1, 100, 101, 1, 2, 0x0d, 0x3d
        ]);
        const named = gw.socksConnectRequest("office-pc.tail1234.ts.net", 5900);
        expect(named[3]).toBe(3);
        expect(named.subarray(5, 5 + named[4]!).toString()).toBe("office-pc.tail1234.ts.net");
    });

    it("reaches the computer through it and keeps the bytes that followed the reply", async () => {
        const connector = await fakeConnector(0);
        const answer = await gateway().probe({
            host: "100.101.1.2",
            port: 5900,
            via: { socks: { host: "polaris-rdnet-abc", port: connector.port } }
        });
        expect(answer.reason).toBe("reachable");
        expect([...connector.requests[0]!]).toEqual([
            ...gw.socksConnectRequest("100.101.1.2", 5900)
        ]);
    });

    it("says the computer did not answer when the connector could not reach it, and refused when it refused", async () => {
        const unreachable = await fakeConnector(4);
        expect(
            (
                await gateway().probe({
                    host: "100.101.1.2",
                    port: 5900,
                    via: { socks: { host: "polaris-rdnet-abc", port: unreachable.port } }
                })
            ).reason
        ).toBe("noAnswer");
        const refused = await fakeConnector(5);
        expect(
            (
                await gateway().probe({
                    host: "100.101.1.2",
                    port: 5900,
                    via: { socks: { host: "polaris-rdnet-abc", port: refused.port } }
                })
            ).reason
        ).toBe("refused");
    });

    it("tells a connector that is not running apart from the computer", async () => {
        const down = gateway(async () => {
            throw Object.assign(new Error("connect refused"), { code: "ECONNREFUSED" });
        });
        expect(
            (
                await down.probe({
                    host: "100.101.1.2",
                    port: 5900,
                    via: { socks: { host: "polaris-rdnet-abc", port: 1055 } }
                })
            ).reason
        ).toBe("connectorDown");
    });

    it("never asks the connector for its own loopback", async () => {
        const connector = await fakeConnector(0);
        for (const host of ["127.0.0.1", "localhost", "169.254.169.254"]) {
            const answer = await gateway().probe({
                host,
                port: 5900,
                via: { socks: { host: "polaris-rdnet-abc", port: connector.port } }
            });
            expect(answer.reason).not.toBe("reachable");
        }
        expect(connector.requests).toHaveLength(0);
    });
});
