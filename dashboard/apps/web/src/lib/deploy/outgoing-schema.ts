/**
 * The addresses an environment's services may connect to, once it limits them.
 *
 * Pure, so the screen checks an address as it is typed with the rule the server
 * holds it to. Three shapes are taken: a host (`api.example.com`), every subdomain
 * of one (`*.example.com`), and a host with a port (`smtp.example.com:587`). The
 * first two mean the web, ports 443 and 80, and never a private address; naming a
 * port is what opens anything else, an address on the local network included.
 */

import { z } from "zod";

export const OUTGOING_MAX = 200;

const LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

function isAddress(host: string): boolean {
    return IPV4.test(host) && host.split(".").every((part) => Number(part) <= 255);
}

/** A DNS name of two labels or more whose last one is not a number. */
function isName(host: string): boolean {
    const labels = host.split(".");
    return (
        host.length <= 253 &&
        labels.length > 1 &&
        labels.every((label) => LABEL.test(label)) &&
        !/^\d+$/.test(labels.at(-1)!)
    );
}

/** One address in the form it is kept, or null when it is not one. A pasted web
 *  link is read as the host it names. */
export function outgoingEntry(raw: string): string | null {
    const text = raw
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .replace(/[/?#].*$/, "");
    const [, named = "", port] = /^(.*?)(?::(\d{1,5}))?$/.exec(text) ?? [];
    const host = named.replace(/\.$/, "");
    if (host.startsWith("*.")) return port === undefined && isName(host.slice(2)) ? host : null;
    if (!isAddress(host) && !isName(host)) return null;
    if (port === undefined) return host;
    const number = Number(port);
    return number >= 1 && number <= 65535 ? `${host}:${number}` : null;
}

/** The list, each address once in the form it is kept. */
export const outgoingHostsSchema = z
    .array(z.string().max(300))
    .max(OUTGOING_MAX)
    .transform((list, context) => {
        const kept = new Set<string>();
        for (const raw of list) {
            const entry = outgoingEntry(raw);
            if (entry) kept.add(entry);
            else
                context.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: `${raw.slice(0, 80)} is not an address services can connect to`
                });
        }
        return [...kept].sort();
    });

/** The stored list. One that cannot be read allows nothing, never everything. */
export function storedOutgoing(stored: string | null | undefined): string[] {
    try {
        const parsed = outgoingHostsSchema.safeParse(JSON.parse(stored || "[]"));
        return parsed.success ? parsed.data : [];
    } catch {
        return [];
    }
}

export interface OutgoingPolicy {
    readonly exact: readonly string[];
    readonly suffixes: readonly string[];
    readonly trusted: readonly string[];
    /** Whether the services beside the proxy are reached through it by name. */
    readonly beside: true;
}

/**
 * The list as the proxy enforces it. `own` is this Polaris's address, which a
 * service's flags, stored data and email are asked for at.
 */
export function outgoingPolicy(hosts: readonly string[], own: string | null): OutgoingPolicy {
    const trusted = hosts.filter((entry) => entry.includes(":"));
    const web = hosts.filter((entry) => !entry.includes(":"));
    if (own) {
        const url = new URL(own);
        trusted.push(`${url.hostname}:${url.port || (url.protocol === "https:" ? 443 : 80)}`);
    }
    return {
        exact: web.filter((entry) => !entry.startsWith("*.")),
        suffixes: web.filter((entry) => entry.startsWith("*.")).map((entry) => entry.slice(2)),
        trusted: [...new Set(trusted)].sort(),
        beside: true
    };
}

/** What keeps one service from running with no way out but the proxy. */
export type OutgoingObstacle = "cluster" | "compose" | "port" | "networks" | "links" | "paths";

export interface OutgoingFacts {
    readonly runtime: string;
    readonly sourceType?: string | null;
    readonly published: boolean;
    readonly otherNetworks: boolean;
    readonly linked: boolean;
    readonly acrossServers: boolean;
}

/** The first thing in the way, or null when nothing is. */
export function outgoingObstacle(service: OutgoingFacts): OutgoingObstacle | null {
    if (service.runtime !== "compose") return "cluster";
    if (service.sourceType === "compose") return "compose";
    if (service.published) return "port";
    if (service.otherNetworks) return "networks";
    if (service.linked) return "links";
    if (service.acrossServers) return "paths";
    return null;
}
