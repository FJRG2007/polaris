/**
 * The inbound rules a provider firewall should hold for a server, worked out
 * from the host firewall's allowed list. Pure, so the diff every provider
 * applies can be asserted in a test without a network.
 */

export type FirewallProtocol = "tcp" | "udp";

/** One allowed port range for one protocol, open to every IPv4 and IPv6 source. */
export interface FirewallRule {
    readonly protocol: FirewallProtocol;
    readonly from: number;
    readonly to: number;
}

/** Every source address, both families: the host firewall decides who gets in. */
export const ANYWHERE = { ipv4: "0.0.0.0/0", ipv6: "::/0" } as const;

/** The description Polaris writes on every rule it adds, so it only ever removes its own. */
export const RULE_MARK = "polaris";

/**
 * The rules for the ports the host firewall leaves open (`tcp:22`, `udp:27015`):
 * what Polaris's own firewall would let in is what the provider's lets through.
 */
export function desiredRules(open: readonly string[]): FirewallRule[] {
    // SSH stays reachable whatever the host firewall says: Polaris manages the server over it.
    const ports: Record<FirewallProtocol, Set<number>> = { tcp: new Set([22]), udp: new Set() };
    for (const word of open) {
        const match = /^(tcp|udp):(\d{1,5})$/.exec(word.trim().toLowerCase());
        if (!match) continue;
        const port = Number(match[2]);
        if (port >= 1 && port <= 65535) ports[match[1] as FirewallProtocol].add(port);
    }
    return (["tcp", "udp"] as const).flatMap((protocol) => coalesce(protocol, ports[protocol]));
}

/** Consecutive ports as one range, so a provider's rule quota is not spent port by port. */
function coalesce(protocol: FirewallProtocol, ports: ReadonlySet<number>): FirewallRule[] {
    const sorted = [...ports].sort((a, b) => a - b);
    const rules: FirewallRule[] = [];
    for (const port of sorted) {
        const last = rules[rules.length - 1];
        if (last && last.to === port - 1) rules[rules.length - 1] = { ...last, to: port };
        else rules.push({ protocol, from: port, to: port });
    }
    return rules;
}

export function ruleKey(rule: FirewallRule): string {
    return `${rule.protocol}:${rule.from}-${rule.to}`;
}

/** What to add and what to take away so the current rules become the desired ones. */
export function diffRules(
    desired: readonly FirewallRule[],
    current: readonly FirewallRule[]
): { toAdd: FirewallRule[]; toRemove: FirewallRule[] } {
    const want = new Set(desired.map(ruleKey));
    const have = new Set(current.map(ruleKey));
    return {
        toAdd: dedupe(desired).filter((rule) => !have.has(ruleKey(rule))),
        toRemove: dedupe(current).filter((rule) => !want.has(ruleKey(rule)))
    };
}

function dedupe(rules: readonly FirewallRule[]): FirewallRule[] {
    const seen = new Map<string, FirewallRule>();
    for (const rule of rules) seen.set(ruleKey(rule), rule);
    return [...seen.values()];
}

/** `22` or `8000-8010`, as most provider APIs and readers write a range. */
export function portRange(rule: FirewallRule): string {
    return rule.from === rule.to ? String(rule.from) : `${rule.from}-${rule.to}`;
}
