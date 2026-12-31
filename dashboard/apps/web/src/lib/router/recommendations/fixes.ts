/**
 * What a fix writes on the router, as the changes the apply machinery takes and
 * can undo. Pure. Records added here are marked `polaris:rec-...`, which no
 * network or internet plan reconciles, so applying one never removes them.
 */

import { interfaceLists } from "./firewall";
import type { Op } from "../equipment/reconcile";
import type { RecommendationCode } from "./types";
import type { RosRecord } from "../equipment/routeros";
import { dnsExposed, exposedServices, wanInterfaces, type RouterFacts } from "./detect";

const FILTER = "/ip/firewall/filter";

/** A menu that is one record, as `/ip/upnp`. */
function setOne(menu: string, before: RosRecord, fields: RosRecord): Op {
    return { kind: "set", menu, id: "", fields, before, selector: "" };
}

/** Sets one record of a menu that has names, undone by that name. */
function setNamed(menu: string, record: RosRecord, fields: RosRecord): Op {
    const name = record.name ?? "";
    // The name goes into the undo script: anything else in it is refused.
    if (!record[".id"] || !/^[A-Za-z0-9._@-]+$/.test(name))
        throw new Error("a record this cannot select");
    return {
        kind: "set",
        menu,
        id: record[".id"],
        fields,
        before: record,
        selector: `name="${name}"`
    };
}

/** Drops traffic to some ports from the internet side, ahead of every other rule. */
function dropFromWan(
    facts: RouterFacts,
    label: string,
    protocol: "tcp" | "udp",
    ports: readonly number[]
): Op[] {
    const wans = wanInterfaces(facts);
    const list = interfaceLists(facts.members).get("WAN");
    const places: [string, string][] =
        list && wans.every((wan) => list.has(wan))
            ? [["in-interface-list", "WAN"]]
            : wans.map((wan) => ["in-interface", wan]);
    const first = facts.filter?.find((one) => one.dynamic !== "true")?.[".id"];
    return places.map(([field, value]) => {
        const key = `rec-${label}-${protocol}-${ports.join("-")}-${value}`;
        return {
            kind: "add",
            menu: FILTER,
            key,
            fields: {
                chain: "input",
                action: "drop",
                protocol,
                "dst-port": ports.join(","),
                [field]: value,
                comment: `polaris:${key}`
            },
            ...(first ? { placeBefore: first } : {})
        };
    });
}

/** The changes that carry out a recommendation; empty when there is nothing left to do. */
export function fixOps(code: RecommendationCode, facts: RouterFacts): Op[] {
    switch (code) {
        case "wanManagement": {
            const ports = [...new Set(exposedServices(facts).map((one) => one.port))].sort(
                (a, b) => a - b
            );
            return ports.length ? dropFromWan(facts, "mgmt", "tcp", ports) : [];
        }
        case "wanDns":
            return dnsExposed(facts)
                ? [
                      ...dropFromWan(facts, "dns", "udp", [53]),
                      ...dropFromWan(facts, "dns", "tcp", [53])
                  ]
                : [];
        case "upnp":
            return facts.upnp ? [setOne("/ip/upnp", facts.upnp, { enabled: "no" })] : [];
        case "openProxy":
            return [
                ...(facts.proxy?.enabled === "true"
                    ? [setOne("/ip/proxy", facts.proxy, { enabled: "no" })]
                    : []),
                ...(facts.socks?.enabled === "true"
                    ? [setOne("/ip/socks", facts.socks, { enabled: "no" })]
                    : [])
            ];
        case "ntpOff":
            return facts.ntp
                ? [
                      setOne("/system/ntp/client", facts.ntp, {
                          enabled: "yes",
                          ...(facts.ntp.servers ? {} : { servers: "pool.ntp.org" })
                      })
                  ]
                : [];
        case "cleartextServices":
            return facts.services
                .filter(
                    (one) =>
                        one.dynamic !== "true" &&
                        one.disabled !== "true" &&
                        (one.name === "telnet" || one.name === "ftp")
                )
                .map((one) => setNamed("/ip/service", one, { disabled: "yes" }));
        case "defaultAdmin":
            // Never the account Polaris itself signs in with.
            if (facts.own.name === "admin") return [];
            return facts.users
                .filter((one) => one.name === "admin" && one.disabled !== "true")
                .map((one) => setNamed("/user", one, { disabled: "yes" }));
        default:
            return [];
    }
}
