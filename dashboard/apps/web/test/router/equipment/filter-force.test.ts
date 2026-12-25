import { describe, expect, it } from "vitest";
import * as dns from "@/lib/router/equipment/ros-dns";
import { diff, type DesiredState } from "@/lib/router/equipment/reconcile";

const FILTER = "192.168.88.10";
const lan = { id: "main", name: "Main", cidr: "192.168.88.0/24", gateway: "192.168.88.1" };
const guest = { id: "guest1", name: "Guests", cidr: "10.0.20.0/24", gateway: "10.0.20.1" };

describe("forcing the Polaris filter", () => {
    it("redirects port 53 and closes encrypted DNS round the filter", () => {
        const { nat, filter } = dns.filterRules([guest], FILTER);
        expect(nat.map((one) => [one.action, one["to-addresses"]])).toEqual([
            ["dst-nat", FILTER],
            ["dst-nat", FILTER]
        ]);
        expect(filter.some((one) => one.action === "drop" && one["dst-port"] === "853")).toBe(true);
        expect(filter.some((one) => one["dst-address"] === "8.8.8.8")).toBe(true);
        const accept = filter.findIndex((one) => one["dst-address"] === FILTER);
        expect(accept).toBeLessThan(filter.findIndex((one) => one.action === "drop"));
    });

    it("leaves the filter's own lookups alone and answers neighbors through the router", () => {
        const { nat, filter } = dns.filterRules([lan], FILTER);
        expect(nat[0]).toMatchObject({ action: "accept", "src-address": FILTER });
        expect(nat.some((one) => one.action === "masquerade")).toBe(true);
        expect(filter[0]).toMatchObject({ action: "accept", "src-address": FILTER });
    });

    it("has the router lift the rules itself while the filter does not answer", () => {
        const [watch] = dns.filterRules([guest], FILTER).watch;
        expect(watch).toMatchObject({
            type: "dns",
            host: dns.FILTER_WATCH_NAME,
            "dns-server": FILTER,
            "startup-delay": "10s"
        });
        expect(watch!["down-script"]).toContain("/ip firewall nat disable");
        expect(watch!["down-script"]).toContain("/ip firewall filter disable");
        expect(watch!["up-script"]).toContain("/ip firewall nat enable");
        expect(dns.filterRules([], FILTER).watch).toEqual([]);
    });

    it("forces only where the router can ask the filter a DNS question", () => {
        for (const version of ["7.16", "7.20.1 (stable)", "8.0"])
            expect(dns.filterWatchSupported(version)).toBe(true);
        for (const version of ["7.15.3 (stable)", "7.8", "6.49.10", ""])
            expect(dns.filterWatchSupported(version)).toBe(false);
    });

    it("keeps rules in step after every check and forgets translated connections", () => {
        const [watch] = dns.filterRules([guest], FILTER).watch;
        expect(watch!["test-script"]).toContain('$status = "down"');
        expect(watch!["test-script"]).toContain("/ip firewall nat enable");
        const [down, up] = watch!["test-script"]!.split(':if ($status = "up")');
        expect(down).toContain("/ip firewall connection remove");
        expect(up).not.toContain("connection remove");
        expect(watch!["down-script"]).toContain("/ip firewall connection remove");
        expect(watch!["up-script"]).not.toContain("connection remove");
    });

    it("changes nothing when applied twice, and replaces a paused set", () => {
        const wanted = dns.filterRules([guest], FILTER).nat;
        const held = wanted.map((rule, at) => ({ ...rule, ".id": `*${at}` }));
        expect(dns.planFilter(held, wanted)).toEqual({ add: [], remove: [] });
        const paused = held.map((rule) => ({ ...rule, disabled: "true" }));
        expect(dns.planFilter(paused, wanted).remove).toHaveLength(held.length);
        expect(dns.filteredNetworks(paused)).toEqual({ ids: ["guest1"], paused: true });
    });

    it("is never removed by a network or line apply", () => {
        const desired: DesiredState = {
            menus: ["/ip/firewall/nat", "/ip/firewall/filter"],
            owned: [],
            foreign: [],
            ordered: ["/ip/firewall/filter"],
            writable: {}
        };
        const rules = [
            { ".id": "*1", comment: "polaris:dns-filter:guest1:udp" },
            { ".id": "*2", comment: "polaris:dns-force:guest1:udp" }
        ];
        const current = new Map([
            ["/ip/firewall/nat", rules],
            ["/ip/firewall/filter", rules]
        ]);
        expect(diff(desired, current)).toEqual([]);
    });
});
