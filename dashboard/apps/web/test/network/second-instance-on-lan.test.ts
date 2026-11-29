/**
 * A second Polaris plugged into the network of the first must not take anything
 * from it (BUG-0085): its `.local` name, its public DNS records, its firewall's
 * view of the LAN, its DHCP, its Philips account session.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/instance-identity", () => ({ ensureInstanceIdentity: async () => null }));

import {
    appDomainFor,
    claimAt,
    losesTiebreak,
    nextIndex,
    packetConflicts,
    storedIndex,
    storedText
} from "../../../../mdns/naming.mjs";
import { lanNetworks } from "../../../../mdns/address.mjs";
import { parseLocalName, renderLocalNameRoute } from "../../src/lib/local-name";
import { isOwnNetworkAddress, parseOwnNetworks } from "../../src/lib/own-networks";
import { philipsClientId } from "../../../places/src/lib/integrations/philips-cloud";
import { dhcpProbePorts, readDhcpProbe, renderDhcpProbe } from "../../src/lib/router/plan";
import { commentWithTag, instanceTag, taggedInstance } from "../../src/lib/dns/instance-tag";

describe("instance tags on DNS records", () => {
    it("keeps the operator's comment and replaces another tag", () => {
        const mine = instanceTag("plr_mine");
        const theirs = instanceTag("plr_theirs");
        expect(taggedInstance(`hi ${theirs}`)).toBe(theirs);
        expect(commentWithTag(`home line ${theirs}`, mine)).toBe(`home line ${mine}`);
        expect(commentWithTag("x".repeat(200), mine).length).toBeLessThanOrEqual(100);
    });
});

const OWN = ["192.168.1.20"];

describe("mDNS name claim", () => {
    it("steps to polaris-2 and plr-2.local when another box answers for polaris.local", () => {
        const first = claimAt("polaris", 1);
        expect(first).toMatchObject({ fqdn: "polaris.local", appDomain: "plr.local" });
        const answer = { answers: [{ name: "polaris.local", type: "A", data: "192.168.1.10" }] };
        expect(packetConflicts(answer, first, OWN)).toBe(true);
        const second = claimAt("polaris", nextIndex(first.index));
        expect(second).toMatchObject({
            host: "polaris-2",
            fqdn: "polaris-2.local",
            appDomain: "plr-2.local",
            service: "Polaris (2)._http._tcp.local"
        });
    });

    it("never treats its own looped-back announcement as a conflict", () => {
        const claim = claimAt("polaris", 1);
        const own = { answers: [{ name: "POLARIS.local", type: "A", data: "192.168.1.20" }] };
        expect(packetConflicts(own, claim, OWN)).toBe(false);
    });

    it("sees a service instance pointing at another host as a conflict", () => {
        const claim = claimAt("polaris", 1);
        const srv = {
            answers: [{ name: "Polaris._http._tcp.local", type: "SRV", data: { target: "other.local" } }]
        };
        expect(packetConflicts(srv, claim, OWN)).toBe(true);
    });

    it("keeps the stored index across reboots, and only for the same base name", () => {
        const text = storedText(claimAt("polaris", 2));
        expect(storedIndex(text, "polaris")).toBe(2);
        expect(storedIndex(text, "casa")).toBe(1);
        expect(storedIndex("garbage", "polaris")).toBe(1);
        expect(appDomainFor(1)).toBe("plr.local");
    });

    it("breaks a simultaneous probe by the greater address (RFC 6762 8.2)", () => {
        const claim = claimAt("polaris", 1);
        const probe = (ip: string) => ({
            questions: [{ name: "polaris.local", type: "ANY" }],
            authorities: [{ name: "polaris.local", type: "A", data: ip }]
        });
        expect(losesTiebreak(probe("192.168.1.30"), claim, "192.168.1.20")).toBe(true);
        expect(losesTiebreak(probe("192.168.1.5"), claim, "192.168.1.20")).toBe(false);
        expect(losesTiebreak(probe("192.168.1.20"), claim, "192.168.1.20")).toBe(false);
    });

    it("publishes the LAN networks, not virtual or link-local ones", () => {
        const nets = lanNetworks({
            eth0: [{ family: "IPv4", address: "192.168.1.20", cidr: "192.168.1.20/24", internal: false }],
            docker0: [{ family: "IPv4", address: "172.17.0.1", cidr: "172.17.0.1/16", internal: false }],
            wlan0: [{ family: "IPv4", address: "169.254.3.3", cidr: "169.254.3.3/16", internal: false }]
        });
        expect(nets).toEqual(["192.168.1.20/24"]);
    });
});

describe("the dashboard's local name", () => {
    it("reads the claimed name, and falls back to the configured one", () => {
        const raw = JSON.stringify({ host: "polaris-2", appDomain: "plr-2.local" });
        expect(parseLocalName(raw, {})).toEqual({
            host: "polaris-2",
            fqdn: "polaris-2.local",
            appDomain: "plr-2.local"
        });
        expect(parseLocalName(null, { POLARIS_MDNS_HOSTNAME: "Casa" }).fqdn).toBe("casa.local");
        expect(parseLocalName('{"host":"bad name"}', {}).fqdn).toBe("polaris.local");
    });

    it("routes a claimed name the compose labels do not carry, with an explicit priority", () => {
        const name = parseLocalName(JSON.stringify({ host: "polaris-2", appDomain: "plr-2.local" }), {});
        const file = renderLocalNameRoute(name, "http://web:3000");
        expect(file).toContain("Host(`polaris-2.local`)");
        expect(file).toContain("priority: 50");
        expect(renderLocalNameRoute(parseLocalName(null, {}), "http://web:3000")).not.toContain(
            "Host("
        );
    });
});

describe("firewall spares this box's own network", () => {
    const own = parseOwnNetworks("192.168.1.20/24\ngateway 192.168.1.1\n", []);

    it("never auto-bans the LAN or the router, but strangers still", () => {
        expect(isOwnNetworkAddress("192.168.1.1", own)).toBe(true);
        expect(isOwnNetworkAddress("192.168.1.77", own)).toBe(true);
        expect(isOwnNetworkAddress("10.0.0.5", own)).toBe(false);
        expect(isOwnNetworkAddress("8.8.8.8", own)).toBe(false);
    });

    it("falls back to the published addresses as /24s for an older responder", () => {
        const fallback = parseOwnNetworks("", ["10.1.2.3"]);
        expect(isOwnNetworkAddress("10.1.2.200", fallback)).toBe(true);
    });
});

describe("router refuses to start a second DHCP server", () => {
    it("asks only the ports that exist and are not Wi-Fi or VLAN", () => {
        expect(
            dhcpProbePorts({
                lans: [
                    { interface: "eth1", vlan: null },
                    { interface: "eth1", vlan: 20 },
                    { interface: "wlan0", vlan: null, wifi: { ssid: "x" } }
                ]
            })
        ).toEqual(["eth1"]);
    });

    it("renders a probe that passes no unsafe interface name to the shell", () => {
        const script = renderDhcpProbe(["eth1", "eth2;reboot"]);
        expect(script).toContain("for port in eth1; do");
        expect(script).not.toContain("reboot");
        expect(renderDhcpProbe([])).not.toContain("python3");
    });

    it("reads which ports another server answered on", () => {
        expect(readDhcpProbe("noise\ndhcp-server eth1 192.168.1.1\n")).toEqual([
            { port: "eth1", server: "192.168.1.1" }
        ]);
        expect(readDhcpProbe("")).toEqual([]);
    });
});

describe("Philips cloud client id per instance", () => {
    it("tells two installs on one account apart, and keeps the old id without a tag", () => {
        const user = "0123456789abcdef0123456789abcdef";
        const device = "da-11111111-2222-3333-4444-555555555555";
        expect(philipsClientId(user, device)).toMatch(/_polaris$/);
        expect(philipsClientId(user, device, "a1b2c3d4")).toMatch(/_polaris-a1b2c3d4$/);
        expect(philipsClientId(user, device, "a1b2c3d4")).not.toBe(
            philipsClientId(user, device, "0f0f0f0f")
        );
    });
});
