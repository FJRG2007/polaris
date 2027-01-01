/**
 * What a service running on several servers has to be, which of them visitors are led
 * to, and what that changes in a DNS record. Pure: `service.ts` reads the world and
 * does what these answer.
 */

import { z } from "zod";
import type { DomainHealth } from "@/lib/domain-health-probe";

export const SPREAD_PROBLEMS = [
    /** Its files are on one server. */
    "files",
    "swarm",
    "compose-file",
    /** It stops while nobody visits it, which each server would decide alone. */
    "sleeps",
    /** Its releases stay up side by side, each at an address of its own. */
    "releases",
    /** It talks to others in a way no private path carries. */
    "neighbors",
    /** Its environment limits where it connects to, which holds on one server. */
    "limited",
    "same-server",
    /** The running release's image was not kept, so there is nothing to start there. */
    "no-image",
    "server-away",
    "not-started"
] as const;
export type SpreadProblem = (typeof SPREAD_PROBLEMS)[number];

export function readProblem(value: string | null): SpreadProblem | null {
    return SPREAD_PROBLEMS.find((one) => one === value) ?? null;
}

/** Why a service cannot run on this other server, or null. */
export function spreadRefusal(app: {
    readonly sourceType: string;
    readonly targetId: string;
    readonly target: { readonly runtime: string };
    readonly volumes: readonly unknown[];
    readonly keepReleases: boolean;
    readonly sleepAfterMinutes: number | null;
    readonly environment: { readonly networkMode: string };
    /** The other server, or null while none is chosen. */
    readonly other: { readonly id: string; readonly runtime: string } | null;
}): SpreadProblem | null {
    if (app.target.runtime === "swarm" || app.other?.runtime === "swarm") return "swarm";
    if (app.sourceType === "compose") return "compose-file";
    if (app.volumes.length > 0) return "files";
    if (app.keepReleases) return "releases";
    if (app.sleepAfterMinutes) return "sleeps";
    if (app.environment.networkMode === "limited") return "limited";
    if (app.targetId === app.other?.id) return "same-server";
    return null;
}

/** Looks in a row without an answer before nobody is led to a server any more. */
export const MISSES_OUT = 2;
/** How long a start that failed is left before it is tried again. */
export const TRY_AGAIN_MS = 5 * 60_000;
/** How long a server taken off goes on answering once nobody is led there: past what a
 *  resolver holds an answer for. */
export const LEAVE_MS = 2 * 60_000;
/** After this long, one that cannot be reached is let go of. */
export const LET_GO_MS = 24 * 60 * 60_000;
/** How often a record that needs no change is read again. */
export const REREAD_MS = 10 * 60_000;

/** Whether a server is answering for the service itself: an error page of its own is an
 *  answer, and the edge's in its place is not. */
export function answersFor(health: Pick<DomainHealth, "code" | "notRouted">): boolean {
    if (health.code === null || health.notRouted) return false;
    return health.code < 502 || health.code > 504;
}

/** Whether only the certificate stopped somebody from asking: one is still on its way, or
 *  whatever stands in front of the server has the good one. */
export function onlyCertificate(health: Pick<DomainHealth, "code" | "errorCode">): boolean {
    return health.code === null && /CERT|TLS|SSL|SELF_SIGNED/.test(health.errorCode ?? "");
}

const spreadSchema = z.object({
    /** Since when its own server has not answered, and looks in a row without one. */
    missedSince: z.string().nullable().default(null),
    misses: z.number().int().default(0),
    /** Every address Polaris has led visitors to, which are its own to take away. */
    ours: z.array(z.string()).default([]),
    /** When another server became its own because that one stopped, and which it was. */
    tookOverAt: z.string().nullable().default(null),
    tookOverFrom: z.string().nullable().default(null),
    names: z
        .array(
            z.object({
                hostname: z.string(),
                /**
                 * - `everywhere` - its record leads to every server that answers.
                 * - `edge` - Polaris's own edge answers it and shares it out.
                 * - `fixed` - a free address that spells one server's own.
                 * - `dns` - its record is somewhere Polaris cannot write.
                 */
                how: z.enum(["everywhere", "edge", "fixed", "dns"]),
                /** The addresses its record was last left with, and when. */
                written: z.array(z.string()).default([]),
                at: z.number().default(0),
                /** The lifetime its record had before, in seconds. */
                ttl: z.number().default(0),
                /** It had no record of its own: a wildcard answered for it. */
                minted: z.boolean().default(false)
            })
        )
        .default([])
});
export type Spread = z.infer<typeof spreadSchema>;
export type SpreadName = Spread["names"][number];

export function readSpread(value: string | null): Spread {
    try {
        const parsed = spreadSchema.safeParse(JSON.parse(value ?? "{}"));
        if (parsed.success) return parsed.data;
    } catch {
        // Unreadable: worked out again from nothing, below.
    }
    return spreadSchema.parse({});
}

const provenSchema = z.array(z.string());

export function readProven(value: string): string[] {
    try {
        return provenSchema.parse(JSON.parse(value));
    } catch {
        return [];
    }
}

/** A server that may be led to. */
export interface Place {
    readonly ip: string | null;
    readonly healthy: boolean;
    /** The addresses it was seen answering, or null for the service's own server. */
    readonly proven: readonly string[] | null;
}

/** Where one address should lead. Null leaves its record as it is: with nobody
 *  answering, taking a server away helps nobody. */
export function ledTo(hostname: string, places: readonly Place[]): string[] | null {
    const good = places.flatMap((one) =>
        one.ip && one.healthy && (one.proven === null || one.proven.includes(hostname))
            ? [one.ip]
            : []
    );
    return good.length > 0 ? [...new Set(good)].sort() : null;
}

export interface HeldRecord {
    readonly id: string;
    readonly content: string;
    readonly proxied: boolean;
}

/** What to change so a name leads to `wanted`, or null when what is there is somebody
 *  else's arrangement. */
export function recordChanges(
    records: readonly HeldRecord[],
    wanted: readonly string[],
    ours: readonly string[]
): { readonly add: string[]; readonly remove: string[]; readonly proxied: boolean } | null {
    if (!records.some((one) => ours.includes(one.content))) return null;
    const held = new Set<string>();
    const remove: string[] = [];
    for (const one of records) {
        if (!ours.includes(one.content)) continue;
        if (wanted.includes(one.content) && !held.has(one.content)) held.add(one.content);
        else remove.push(one.id);
    }
    return {
        add: wanted.filter((ip) => !held.has(ip)),
        remove,
        proxied: records.some((one) => one.proxied)
    };
}

/** The wildcards that answer for a name with no record of its own, closest first. */
export function wildcardsOver(hostname: string): string[] {
    const labels = hostname.split(".").slice(1);
    return labels
        .slice(0, -1)
        .map((_, at) => `*.${labels.slice(at).join(".")}`)
        .filter((one) => one !== hostname);
}

/** What a server is asked for by a wildcard name: any name under it will do. */
export function askedAs(hostname: string): string {
    return hostname.startsWith("*.") ? `polaris-check${hostname.slice(1)}` : hostname;
}
