import { execFileSync } from "node:child_process";
import * as wg from "@/lib/vpn/wireguard";
import { describe, expect, it } from "vitest";
import {
    PROXY_PROOF_HOST,
    edgeIsReady,
    parseProxyUsage,
    renderProxyEdge,
    renderProxyScript
} from "@/lib/vpn/browser-proxy";

const access = {
    nodes: [],
    deviceLimit: 5,
    dataLimitGb: null,
    expiresAt: null,
    suspended: false,
    usedBytes: 0n
};
const NOW = new Date("2026-11-02T00:00:00Z");

describe("node addresses", () => {
    it("gives every node its own range", () => {
        expect(wg.nodeSubnet(0).cidr).not.toBe(wg.nodeSubnet(1).cidr);
    });

    it("reuses the lowest free address and stops when full", () => {
        const first = wg.freeHost([]);
        expect(first).not.toBeNull();
        expect(wg.freeHost([first as number])).not.toBe(first);
        const all = Array.from({ length: wg.MAX_DEVICES_ON_NODE + 2 }, (_, index) => index);
        expect(wg.freeHost(all)).toBeNull();
    });
});

describe("standing", () => {
    it("reads active with nothing against it", () => {
        expect(wg.accessStanding(access, NOW)).toBe("active");
    });

    it("puts suspension first, then expiry, then traffic", () => {
        const expired = { ...access, expiresAt: new Date("2026-01-01T00:00:00Z") };
        expect(wg.accessStanding({ ...expired, suspended: true }, NOW)).toBe("suspended");
        expect(wg.accessStanding(expired, NOW)).toBe("expired");
        const spent = { ...access, dataLimitGb: 1, usedBytes: 2n * 1024n ** 3n };
        expect(wg.accessStanding(spent, NOW)).toBe("overLimit");
    });

    it("treats an empty node list as every node", () => {
        expect(wg.mayUseNode(access, "a")).toBe(true);
        expect(wg.mayUseNode({ ...access, nodes: ["b"] }, "a")).toBe(false);
    });
});

describe("node rules", () => {
    const direct = wg.renderNodeRules({ index: 0, port: 51820, exit: "direct" });
    const tor = wg.renderNodeRules({ index: 0, port: 51820, exit: "tor" });

    it("keeps devices apart and away from private networks", () => {
        expect(direct).toContain("192.168.0.0/16");
        expect(direct).toContain("masquerade");
    });

    it("lets nothing leave a Tor node except through Tor", () => {
        expect(tor).not.toContain("masquerade");
        expect(tor).toContain("redirect to");
    });
});

describe("a Tor node and this Polaris", () => {
    const POLARIS = "203.0.113.10";
    const polaris = { hosts: ["polaris.example.com"], addresses: [POLARIS, "198.51.100.20"] };
    const plan = { index: 0, port: 51820, exit: "tor" as const, polaris };
    const rules = wg.renderNodeRules(plan);
    const own = "{ 198.51.100.20, 203.0.113.10 }";
    const lines = rules.split("\n").map((line) => line.trim());

    it("lets web traffic to this Polaris alone go around Tor, from the node's own address", () => {
        const forward = `iifname "polaris-vpn" tcp dport { 80, 443 } ct original ip daddr ${own} accept`;
        expect(lines).toContain(forward);
        expect(lines).toContain(`oifname "polaris-vpn" ct state established,related ct original ip daddr ${own} accept`);
        expect(lines).toContain(`ip saddr 10.128.0.0/20 ip daddr ${own} oifname != "polaris-vpn" masquerade`);
        // Nothing else is masqueraded, and the rest still drops.
        expect(rules.match(/masquerade/g)).toHaveLength(1);
        const chain = lines.indexOf("type filter hook forward priority filter - 1; policy accept;");
        expect(lines.indexOf(forward, chain)).toBeGreaterThan(chain);
        expect(lines.indexOf(forward, chain)).toBeLessThan(lines.indexOf('iifname "polaris-vpn" drop', chain));
    });

    it("skips the Tor redirect only for those, and keeps DNS on Tor", () => {
        const nat = lines.indexOf("type nat hook prerouting priority dstnat; policy accept;");
        const bypass = lines.indexOf(`iifname "polaris-vpn" ip daddr ${own} tcp dport { 80, 443 } accept`, nat);
        expect(bypass).toBeGreaterThan(nat);
        expect(bypass).toBeLessThan(lines.indexOf('iifname "polaris-vpn" tcp flags syn redirect to :9040'));
        expect(lines).toContain('iifname "polaris-vpn" udp dport 53 redirect to :5353');
        expect(rules).not.toMatch(/udp dport 53 accept|dport 53 .*accept/);
    });

    it("never lets a private, loopback, multicast or malformed address through", () => {
        const bypass = wg.polarisBypass({
            ...plan,
            polaris: {
                hosts: ["polaris.example.com", "bad host;rm", "localhost", "10.0.0.1"],
                addresses: ["192.168.1.2", "10.0.0.1", "127.0.0.1", "100.64.0.1", "0.1.2.3", "224.0.0.1", "1.2.3.4; drop", "::1", POLARIS]
            }
        });
        expect(bypass).toEqual({ hosts: ["polaris.example.com"], addresses: [POLARIS] });
    });

    it("renders exactly the old rules on a direct node, and on a Tor node that knows no address", () => {
        const direct = { index: 0, port: 51820, exit: "direct" as const };
        expect(wg.renderNodeRules({ ...direct, polaris })).toBe(wg.renderNodeRules(direct));
        const bare = wg.renderNodeRules({ ...plan, polaris: { hosts: [], addresses: [] } });
        expect(bare).toBe(wg.renderNodeRules({ index: 0, port: 51820, exit: "tor" }));
        expect(bare).not.toContain("masquerade");
    });

    it("has the browser proxy dial this Polaris directly, to its listed addresses only", () => {
        const script = renderProxyScript({ tor: true, polaris: wg.polarisBypass(plan) });
        expect(script).toContain('POLARIS_HOSTS = frozenset(["polaris.example.com"])');
        expect(script).toContain('POLARIS_ADDRESSES = frozenset(["198.51.100.20","203.0.113.10"])');
        expect(script).toContain("address = await polaris_address(host, port)");
        // A direct node's proxy is the one it always was.
        expect(renderProxyScript({ tor: false, polaris: wg.polarisBypass(plan) })).toBe(renderProxyScript({ tor: false }));
        expect(renderProxyScript({ tor: true, polaris: { hosts: [], addresses: [] } })).toBe(renderProxyScript({ tor: true }));
    });

    it("reaches existing nodes on the pass's sync, changing only what differs", () => {
        const sync = wg.renderNodeSync(plan, []);
        expect(sync).toContain("wg syncconf polaris-vpn");
        expect(sync).toContain("cmp -s /etc/polaris-vpn/rules.nft.next /etc/polaris-vpn/rules.nft");
        expect(sync).toContain("nft -c -f /etc/polaris-vpn/rules.nft.next");
        expect(sync).toContain("systemctl try-restart polaris-vpn-proxy.service");
        expect(sync).toContain(rules);
        // Checked before it replaces the rules in force, and loaded only after.
        expect(sync.indexOf("nft -c -f")).toBeLessThan(sync.indexOf("mv /etc/polaris-vpn/rules.nft.next"));
        // A node never set up is left for its set-up.
        expect(wg.renderNodeRefresh(plan)).toContain("[ -f /etc/polaris-vpn/rules.nft ] || exit 0");
    });

    it("sets a new node up with the same rules and proxy the sync keeps", () => {
        const apply = wg.renderNodeApply(plan, []);
        expect(apply).toContain(rules);
        expect(apply).toContain(renderProxyScript({ tor: true, polaris: wg.polarisBypass(plan) }));
    });
});

describe("counters", () => {
    it("adds growth, and a restarted interface counts from zero", () => {
        expect(wg.counterGrowth(150n, 100n)).toBe(50n);
        expect(wg.counterGrowth(20n, 100n)).toBe(20n);
    });
});

describe("endpoints", () => {
    it("tells a public address from a private one", () => {
        expect(wg.isPublicEndpoint("192.168.1.10")).toBe(false);
        expect(wg.isPublicEndpoint("10.0.0.1")).toBe(false);
        expect(wg.isPublicEndpoint("vpn.example.test")).toBe(true);
    });
});

describe("the scripts sent to a node", () => {
    const peer = { publicKey: `${"A".repeat(43)}=`, host: 2 };
    const direct = { index: 0, port: 51820, exit: "direct" as const };

    it.each([
        ["direct", wg.renderNodeApply(direct, [peer])],
        ["tor", wg.renderNodeApply({ ...direct, exit: "tor" }, [peer])],
        ["no devices", wg.renderNodeApply(direct, [])],
        ["peer sync", wg.renderPeerSync(direct, [peer])],
        ["node sync", wg.renderNodeSync(direct, [peer])],
        [
            "tor node sync",
            wg.renderNodeSync({ ...direct, exit: "tor", polaris: { hosts: ["polaris.example.com"], addresses: ["203.0.113.10"] } }, [peer])
        ],
        ["refresh", wg.renderNodeRefresh(direct)]
    ])("parse as shell: %s", (_name, script) => {
        expect(() => execFileSync("sh", ["-n"], { input: script, stdio: "pipe" })).not.toThrow();
    });

    it("keep the peers where a confined wg can read them", () => {
        const peers = wg.renderPeers(direct, [peer]);
        expect(peers).toContain("wg syncconf polaris-vpn /etc/wireguard/polaris-vpn.conf");
        expect(wg.NODE_REMOVE).toContain("/etc/wireguard/polaris-vpn.conf");
    });

    it("let the edge through a firewall that denies by default", () => {
        const rule = "ufw allow from 172.16.0.0/12 to any port 51821 proto tcp";
        expect(wg.renderNodeApply(direct, [])).toContain(rule);
        expect(wg.NODE_REMOVE).toContain("ufw delete allow from 172.16.0.0/12");
    });

    it("change a node that is up without disconnecting its devices", () => {
        const script = wg.renderNodeApply(direct, []);
        // A restart deletes the interface, so only a node that is down gets one.
        expect(script).toMatch(
            /if systemctl is-active --quiet polaris-vpn\.service.*then\n    sh \S+\/up\.sh\nelse\n    systemctl restart polaris-vpn\.service\nfi/
        );
        expect(script.match(/systemctl restart polaris-vpn\.service/g)).toHaveLength(1);
        // Flushing the address drops the routes with it: only when it is another.
        expect(script).toMatch(/grep -qF ' 10\.128\.0\.1\/20 '; then\n    ip -4 addr flush/);
    });

    it("keep packets within what the tunnel carries, both ways", () => {
        const rules = wg.renderNodeRules(direct);
        for (const side of ["iifname", "oifname"])
            expect(rules).toContain(
                `${side} "polaris-vpn" tcp flags syn tcp option maxseg size set rt mtu`
            );
    });

    it("do not let the package manager choose a kernel", () => {
        expect(wg.renderNodeApply(direct, [])).toContain("--no-install-recommends");
    });
});

describe("the browser proxy", () => {
    it("holds its route to the one protocol it speaks", () => {
        const edge = renderProxyEdge("vpn.example.test");
        expect(edge).toContain("options: polaris-vpn-proxy");
        expect(edge).toContain("alpnProtocols: [http/1.1]");
    });

    it("answers the extension's proof by itself, behind the login", () => {
        const script = renderProxyScript({ tor: false });
        const login = script.indexOf("if device is None");
        const proof = script.indexOf(`http://${PROXY_PROOF_HOST}/`);
        expect(proof).toBeGreaterThan(login);
        expect(proof).toBeLessThan(script.indexOf('if method == "CONNECT"'));
    });

    it("trusts only the probe's own line", () => {
        expect(edgeIsReady("welcome\nedge=ready\n")).toBe(true);
        expect(edgeIsReady("said edge=ready once\n")).toBe(false);
    });

    it("reads only ids that are ids", () => {
        const id = "11111111-1111-4111-8111-111111111112";
        expect(parseProxyUsage(`${id} 5\n${"-".repeat(36)} 9\n`)).toEqual([
            { userId: id, used: 5n }
        ]);
    });
});

describe("a node that does not answer", () => {
    const script = wg.renderArrivalCount(51820);

    it("parses as shell", () => {
        expect(() => execFileSync("sh", ["-n"], { input: script, stdio: "pipe" })).not.toThrow();
    });

    it("counts only its own port, after the machine's firewall, adding it on a node set up before it", () => {
        expect(script).toContain(
            "nft add chain inet polaris_vpn reach_51820 '{ type filter hook input priority filter + 10; policy accept; }'"
        );
        expect(script).toContain("nft flush chain inet polaris_vpn reach_51820");
        expect(script).toContain(
            "nft add rule inet polaris_vpn reach_51820 udp dport 51820 counter name reached_51820"
        );
        expect(script).toContain(
            'nft add rule inet polaris_vpn reach_51820 iifname "$wan" udp dport 51820 counter name outside_51820'
        );
        expect(wg.renderArrivalCount(40000)).toContain(
            "udp dport 40000 counter name outside_40000"
        );
    });

    it("counts from outside on the lowest-metric default route's interface", () => {
        const wan = script.split("\n[ -n")[0]?.split("\n").slice(1).join("\n") ?? "";
        const routes = [
            "default via 192.168.1.1 dev wlan0 proto dhcp metric 600",
            "default via 192.168.1.1 dev eth0 proto dhcp metric 100",
            ""
        ].join("\n");
        const said = execFileSync(
            "sh",
            ["-c", `ip() { [ "$2" = "-6" ] || printf '%s' "$ROUTES"; }\n${wan}\necho "$wan"`],
            { env: { ...process.env, ROUTES: routes }, stdio: "pipe" }
        );
        expect(said.toString().trim()).toBe("eth0");
    });

    it("reads nft's own counter output", () => {
        const listed =
            "table inet polaris_vpn {\n\tcounter outside_51820 {\n\t\tpackets 7 bytes 91\n\t}\n}\n";
        const count = script.split("\n").find((line) => line.startsWith("count()")) ?? "";
        const said = execFileSync(
            "sh",
            ["-c", `nft() { printf '%s' "$LISTED"; }\n${count}\ncount outside_51820`],
            {
                env: { ...process.env, LISTED: listed },
                stdio: "pipe"
            }
        );
        expect(said.toString().trim()).toBe("7");
    });

    it("tells a port nothing reaches from one that is reached", () => {
        const read = (outside: [number, number], any: [number, number]) =>
            `before=${outside[0]}\nany_before=${any[0]}\nafter=${outside[1]}\nany_after=${any[1]}\n`;
        expect(wg.arrivalVerdict(read([12, 12], [12, 12]))).toBe("blocked");
        expect(wg.arrivalVerdict(read([12, 19], [12, 19]))).toBe("open");
        expect(wg.arrivalVerdict("")).toBeNull();
        expect(wg.arrivalVerdict("before=3\n")).toBeNull();
    });

    it("cannot tell when the knock only arrived from inside the machine", () => {
        expect(wg.arrivalVerdict("before=4\nany_before=4\nafter=4\nany_after=12\n")).toBeNull();
    });
});
