/**
 * What a router's input chain does with a new connection from the internet.
 * Pure, and deliberately careful: a rule with a matcher this cannot judge is
 * never taken as blocking, and one that may accept answers "unknown" rather
 * than raising an alarm that might be false.
 */

import type { RosRecord } from "../equipment/routeros";

export type Verdict = "open" | "blocked" | "unknown";

export interface Probe {
    readonly protocol: "tcp" | "udp";
    readonly port: number;
    /** The port the packet arrives on. */
    readonly wan: string;
}

/** Interface list name to the interfaces in it. */
export type InterfaceLists = ReadonlyMap<string, ReadonlySet<string>>;

export function interfaceLists(members: readonly RosRecord[]): InterfaceLists {
    const lists = new Map<string, Set<string>>();
    for (const one of members) {
        if (one.disabled === "true" || !one.list || !one.interface) continue;
        const set = lists.get(one.list) ?? new Set<string>();
        set.add(one.interface);
        lists.set(one.list, set);
    }
    return lists;
}

/** Fields that say nothing about which packets a rule matches. */
const BOOKKEEPING = new Set([
    ".id",
    ".nextid",
    "chain",
    "action",
    "comment",
    "disabled",
    "invalid",
    "dynamic",
    "bytes",
    "packets",
    "log",
    "log-prefix",
    "reject-with",
    "jump-target",
    "address-list",
    "address-list-timeout"
]);

const PRIVATE_SOURCE =
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|127\.|169\.254\.)/;

/** True, false, or null when this cannot tell. */
type Match = boolean | null;

const flip = (match: boolean, not: boolean) => (not ? !match : match);

function portIn(spec: string, port: number): boolean {
    return spec.split(",").some((part) => {
        const [from, to] = part.trim().split("-").map(Number);
        return to === undefined ? from === port : port >= from! && port <= to;
    });
}

function matcher(field: string, value: string, probe: Probe, lists: InterfaceLists): Match {
    const not = value.startsWith("!");
    const rest = not ? value.slice(1) : value;
    switch (field) {
        case "protocol":
            return flip(rest === probe.protocol, not);
        case "dst-port":
            return flip(portIn(rest, probe.port), not);
        case "in-interface":
            return flip(rest === probe.wan, not);
        case "in-interface-list": {
            if (rest === "all") return !not;
            if (rest === "none") return not;
            const list = lists.get(rest);
            return list ? flip(list.has(probe.wan), not) : null;
        }
        case "connection-state":
            return flip(rest.split(",").includes("new"), not);
        case "src-address":
            // A stranger on the internet does not send from a private range.
            return !not && PRIVATE_SOURCE.test(rest) ? false : null;
        case "dst-address-type":
            return rest === "local" ? !not : null;
        default:
            return null;
    }
}

export function inputVerdict(
    rules: readonly RosRecord[],
    probe: Probe,
    lists: InterfaceLists
): Verdict {
    for (const rule of rules) {
        if (rule.chain !== "input" || rule.disabled === "true" || rule.invalid === "true")
            continue;
        let match: Match = true;
        for (const [field, value] of Object.entries(rule)) {
            if (BOOKKEEPING.has(field) || value === "") continue;
            const one = matcher(field, value, probe, lists);
            if (one === false) {
                match = false;
                break;
            }
            if (one === null) match = null;
        }
        if (match === false) continue;
        const action = rule.action ?? "accept";
        if (action === "drop" || action === "reject" || action === "tarpit") {
            if (match === true) return "blocked";
        } else if (action === "accept") {
            return match === true ? "open" : "unknown";
        } else if (action === "jump" || action === "return") {
            return "unknown";
        }
    }
    // RouterOS accepts whatever no rule spoke for.
    return "open";
}
