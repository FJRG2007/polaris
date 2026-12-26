/**
 * The router's own WireGuard: what is written for an interface and a peer, the
 * config a road-warrior device gets, the next free tunnel address and how the
 * router's replies read back. Keys here are fixtures, not real keys.
 */

import { describe, expect, it } from "vitest";
import * as wg from "@/lib/router/equipment/wireguard";
import { newKeyPair } from "@/lib/router/equipment/wireguard-keys";

const ROUTER = "00000000-0000-4000-8000-000000000001";
// 32 zero bytes and 32 0xff-ish bytes in base64: fixtures, never a real key.
const FIXTURE_ROUTER_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const FIXTURE_PEER_KEY = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";

describe("interface input", () => {
    const base = {
        routerId: ROUTER,
        name: "wg0",
        port: 51820,
        address: "10.99.0.1/24",
        openFirewall: true
    };
    const ok = (extra: object) => wg.interfaceInputSchema.safeParse({ ...base, ...extra }).success;

    it("takes a name, a port, a tunnel address and an explicit yes or no to the firewall", () => {
        expect(ok({})).toBe(true);
        expect(ok({ name: "0wg" })).toBe(false);
        expect(ok({ name: "wg 0" })).toBe(false);
        expect(ok({ port: 0 })).toBe(false);
        expect(ok({ port: 70000 })).toBe(false);
        expect(ok({ address: "10.99.0.1" })).toBe(false);
        expect(ok({ address: "10.99.0.300/24" })).toBe(false);
        expect(ok({ address: "10.99.0.1/31" })).toBe(false);
        expect(
            wg.interfaceInputSchema.safeParse({ ...base, openFirewall: undefined }).success
        ).toBe(false);
    });

    it("writes the address and the input rule with tags only Polaris's own code reads", () => {
        expect(wg.addressFields({ name: "wg0", address: "10.99.0.1/24" })).toEqual({
            address: "10.99.0.1/24",
            interface: "wg0",
            comment: "polaris-wg:addr:wg0"
        });
        expect(wg.firewallFields({ name: "wg0", port: 51820 })).toEqual({
            chain: "input",
            protocol: "udp",
            "dst-port": "51820",
            action: "accept",
            comment: "polaris-wg:fw:wg0"
        });
    });
});

describe("peer input", () => {
    const base = {
        routerId: ROUTER,
        interface: "wg0",
        label: "Branch",
        publicKey: FIXTURE_PEER_KEY,
        allowedAddress: ["10.99.0.2/32", "10.0.5.0/24"]
    };

    it("needs a real key, addresses, and an endpoint address with its port or neither", () => {
        const ok = (extra: object) => wg.peerInputSchema.safeParse({ ...base, ...extra }).success;
        expect(ok({})).toBe(true);
        expect(ok({ publicKey: "short" })).toBe(false);
        expect(ok({ allowedAddress: [] })).toBe(false);
        expect(ok({ allowedAddress: ["10.99.0.2"] })).toBe(false);
        expect(ok({ endpoint: "vpn.example.test", endpointPort: 51820 })).toBe(true);
        expect(ok({ endpoint: "vpn.example.test" })).toBe(false);
        expect(ok({ endpoint: "bad host!", endpointPort: 51820 })).toBe(false);
        expect(ok({ keepalive: -1 })).toBe(false);
    });

    it("writes the fields RouterOS takes, keepalive in seconds", () => {
        const parsed = wg.peerInputSchema.parse({
            ...base,
            endpoint: "vpn.example.test",
            endpointPort: 51820,
            keepalive: 25
        });
        expect(wg.peerFields(parsed)).toEqual({
            interface: "wg0",
            "public-key": FIXTURE_PEER_KEY,
            "allowed-address": "10.99.0.2/32,10.0.5.0/24",
            "endpoint-address": "vpn.example.test",
            "endpoint-port": "51820",
            "persistent-keepalive": "25s",
            comment: "polaris-wg:peer:Branch"
        });
        expect(wg.peerFields(wg.peerInputSchema.parse(base))).not.toHaveProperty(
            "endpoint-address"
        );
    });

    it("never carries a private key", () => {
        const fields = wg.peerFields(wg.peerInputSchema.parse(base));
        expect(Object.keys(fields).some((name) => name.includes("private"))).toBe(false);
        expect(
            [...wg.INTERFACE_FIELDS, ...wg.PEER_FIELDS].some((name) => name.includes("private"))
        ).toBe(false);
        expect(wg.PEER_FIELDS).not.toContain("preshared-key");
    });
});

describe("tunnel addresses", () => {
    it("hands out the next free /32 after the router's own and the peers'", () => {
        expect(wg.nextFreeAddress("10.99.0.1/24", [])).toBe("10.99.0.2/32");
        expect(
            wg.nextFreeAddress("10.99.0.1/24", [
                { allowedAddress: ["10.99.0.2/32"] },
                { allowedAddress: ["10.99.0.3/32", "10.0.5.0/24"] }
            ])
        ).toBe("10.99.0.4/32");
        expect(wg.nextFreeAddress("10.99.0.1/24", [{ allowedAddress: ["10.99.0.2"] }])).toBe(
            "10.99.0.3/32"
        );
    });

    it("says none when the network is full", () => {
        expect(
            wg.nextFreeAddress("10.99.0.1/30", [{ allowedAddress: ["10.99.0.2/32"] }])
        ).toBeNull();
        expect(wg.nextFreeAddress("not an address", [])).toBeNull();
    });

    it("names the subnet of the router's address", () => {
        expect(wg.networkOf("10.99.0.1/24")).toBe("10.99.0.0/24");
        expect(wg.networkOf("10.99.0.77/26")).toBe("10.99.0.64/26");
    });
});

describe("road-warrior", () => {
    it("writes a config a WireGuard app imports", () => {
        const text = wg.clientConfig({
            privateKey: FIXTURE_PEER_KEY,
            address: "10.99.0.2/32",
            dns: "10.20.30.1",
            routerPublicKey: FIXTURE_ROUTER_KEY,
            endpoint: "vpn.example.test",
            port: 51820,
            allowedIps: ["10.99.0.0/24"],
            keepalive: 25
        });
        expect(text).toBe(
            [
                "[Interface]",
                `PrivateKey = ${FIXTURE_PEER_KEY}`,
                "Address = 10.99.0.2/32",
                "DNS = 10.20.30.1",
                "",
                "[Peer]",
                `PublicKey = ${FIXTURE_ROUTER_KEY}`,
                "Endpoint = vpn.example.test:51820",
                "AllowedIPs = 10.99.0.0/24",
                "PersistentKeepalive = 25",
                ""
            ].join("\n")
        );
    });

    it("leaves out DNS when none is given and brackets an IPv6 endpoint", () => {
        const text = wg.clientConfig({
            privateKey: FIXTURE_PEER_KEY,
            address: "10.99.0.2/32",
            dns: null,
            routerPublicKey: FIXTURE_ROUTER_KEY,
            endpoint: "2001:db8::1",
            port: 51820,
            allowedIps: ["0.0.0.0/0"],
            keepalive: 0
        });
        expect(text).not.toContain("DNS");
        expect(text).not.toContain("PersistentKeepalive");
        expect(text).toContain("Endpoint = [2001:db8::1]:51820");
    });

    it("makes a key pair WireGuard accepts and never the same twice", () => {
        const first = newKeyPair();
        const second = newKeyPair();
        for (const key of [first.privateKey, first.publicKey])
            expect(Buffer.from(key, "base64")).toHaveLength(32);
        expect(
            wg.peerInputSchema.safeParse({
                routerId: ROUTER,
                interface: "wg0",
                label: "Phone",
                publicKey: first.publicKey,
                allowedAddress: ["10.99.0.2/32"]
            }).success
        ).toBe(true);
        expect(first.privateKey).not.toBe(second.privateKey);
        expect(first.publicKey).not.toBe(first.privateKey);
    });

    it("validates what the wizard sends", () => {
        const base = {
            routerId: ROUTER,
            interface: "wg0",
            label: "Phone",
            endpoint: "vpn.example.test",
            fullTunnel: false
        };
        expect(wg.roadWarriorSchema.safeParse(base).success).toBe(true);
        expect(wg.roadWarriorSchema.safeParse({ ...base, dns: "10.20.30.1" }).success).toBe(true);
        expect(wg.roadWarriorSchema.safeParse({ ...base, dns: "dns.example.test" }).success).toBe(
            false
        );
        expect(wg.roadWarriorSchema.safeParse({ ...base, endpoint: "a b" }).success).toBe(false);
        expect(wg.roadWarriorSchema.safeParse({ ...base, label: "" }).success).toBe(false);
    });
});

describe("reading the router", () => {
    const interfaces = [
        {
            ".id": "*1",
            name: "wg0",
            "listen-port": "51820",
            "public-key": FIXTURE_ROUTER_KEY,
            running: "true",
            disabled: "false"
        }
    ];
    const addresses = [
        { address: "10.99.0.1/24", interface: "wg0" },
        { address: "10.20.30.1/24", interface: "bridge" }
    ];
    const rules = [
        {
            chain: "input",
            action: "accept",
            protocol: "udp",
            "dst-port": "51820",
            disabled: "false"
        }
    ];

    it("joins an interface with its address, its port rule and its peers' handshakes and traffic", () => {
        const [one] = wg.readWireguard(
            interfaces,
            [
                {
                    ".id": "*A",
                    interface: "wg0",
                    "public-key": FIXTURE_PEER_KEY,
                    "allowed-address": "10.99.0.2/32",
                    "last-handshake": "1m23s",
                    rx: "1024",
                    tx: "2048",
                    "persistent-keepalive": "25s",
                    comment: "polaris-wg:peer:Phone"
                },
                {
                    ".id": "*B",
                    interface: "wg0",
                    "public-key": FIXTURE_ROUTER_KEY,
                    "allowed-address": "10.99.0.3/32",
                    "last-handshake": "1d2h",
                    comment: "Laptop"
                },
                {
                    ".id": "*C",
                    interface: "wg0",
                    "public-key": FIXTURE_ROUTER_KEY,
                    "allowed-address": "10.99.0.4/32"
                }
            ],
            addresses,
            rules
        );
        expect(one).toMatchObject({
            name: "wg0",
            port: 51820,
            address: "10.99.0.1/24",
            portOpen: true,
            running: true
        });
        expect(one!.peers[0]).toMatchObject({
            id: "*A",
            label: "Phone",
            own: true,
            handshakeAgo: 83,
            connected: true,
            rx: 1024,
            tx: 2048,
            keepalive: 25
        });
        expect(one!.peers[1]).toMatchObject({
            label: "Laptop",
            own: false,
            handshakeAgo: 93_600,
            connected: false
        });
        expect(one!.peers[2]).toMatchObject({ handshakeAgo: null, connected: false, rx: 0 });
    });

    it("sees the port closed without a matching rule or when it is disabled", () => {
        expect(wg.readWireguard(interfaces, [], addresses, [])[0]!.portOpen).toBe(false);
        expect(
            wg.readWireguard(interfaces, [], addresses, [{ ...rules[0]!, disabled: "true" }])[0]!
                .portOpen
        ).toBe(false);
        expect(
            wg.readWireguard(interfaces, [], addresses, [{ ...rules[0]!, "dst-port": "1194" }])[0]!
                .portOpen
        ).toBe(false);
    });

    it("phrases a handshake age in its largest whole unit", () => {
        expect(wg.ageParts(5)).toEqual({ unit: "s", value: 5 });
        expect(wg.ageParts(125)).toEqual({ unit: "m", value: 2 });
        expect(wg.ageParts(7200)).toEqual({ unit: "h", value: 2 });
        expect(wg.ageParts(200_000)).toEqual({ unit: "d", value: 2 });
    });
});
