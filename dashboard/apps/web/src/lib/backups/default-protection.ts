/**
 * Whether Polaris's own data is protected somewhere other than the machine it
 * runs on, and what to do about it when it is not.
 *
 * Pure: facts in, a decision out. `own-protection.ts` gathers the facts and
 * acts on the decision. The reasoning lives here so a test holds it.
 *
 * The default destination ("Polaris data dir") is on the same disk as the
 * database it copies, so a copy there protects against a bad query, not against
 * the disk dying - which is the failure this exists for. Protection that counts
 * is a copy on another machine: a NAS the operator already connected, or a
 * server Polaris already manages.
 *
 * Creating the plan silently is safe here, and that is why it is silent: it is
 * additive (a new destination and a new plan, named for what they are), it
 * writes into its own `polaris-backups` folder on a storage the operator
 * connected themselves, it never touches a plan that exists, and the operator
 * is told what was set up and where. The one thing it will not do is change a
 * plan somebody made: a resource with its own local-only plan is proposed
 * the NAS copy, not given it.
 */

import { NAS_KINDS } from "@/lib/backups/nas-kinds";

/** A place copies could go that is not this machine. */
export interface OffsiteCandidate {
    readonly connectionId: string;
    readonly name: string;
    /** The storage connection's provider, `smb`, `nfs`, `unifi-unas`... */
    readonly kind: string;
    /** `active`, or whatever the connection last said it was. */
    readonly status: string;
    /** Set when a backup destination already points at it. */
    readonly destinationId: string | null;
}

export interface ProtectionFacts {
    /** Null when the database is not being protected at all yet. */
    readonly resource: { readonly planId: string | null } | null;
    /** The destinations of the resource's plan, when it has one. */
    readonly planDestinationKinds: readonly string[];
    readonly candidates: readonly OffsiteCandidate[];
    /** Polaris already made its own plan for this owner once: one that is gone now was removed on purpose. */
    readonly createdBefore?: boolean;
    /** The owner already has a plan of `OWN_PLAN_NAME`, so making another would edit or shadow it. */
    readonly namedPlanExists?: boolean;
}

export type ProtectionDecision =
    | { readonly action: "none"; readonly reason: "offsite" | "no-nas" | "removed" }
    | { readonly action: "create"; readonly target: OffsiteCandidate }
    | { readonly action: "propose"; readonly target: OffsiteCandidate };

/** Destination kinds whose copies are on another machine. */
const OFFSITE_DESTINATIONS: ReadonlySet<string> = new Set(["connection", "host"]);

/** The candidates worth using: a NAS that answers, the likeliest first. */
export function usableNas(candidates: readonly OffsiteCandidate[]): OffsiteCandidate[] {
    const rank = (kind: string) => {
        const at = NAS_KINDS.indexOf(kind as (typeof NAS_KINDS)[number]);
        return at < 0 ? NAS_KINDS.length : at;
    };
    return candidates
        .filter((one) => one.status === "active" && rank(one.kind) < NAS_KINDS.length)
        .sort((a, b) => rank(a.kind) - rank(b.kind));
}

/** Whether these plan destinations keep a copy on another machine. */
export function isOffsite(planDestinationKinds: readonly string[]): boolean {
    return planDestinationKinds.some((kind) => OFFSITE_DESTINATIONS.has(kind));
}

export function decideProtection(facts: ProtectionFacts): ProtectionDecision {
    if (isOffsite(facts.planDestinationKinds)) {
        return { action: "none", reason: "offsite" };
    }
    const [target] = usableNas(facts.candidates);
    if (!target) return { action: "none", reason: "no-nas" };
    // A plan of the operator's own, kept to this machine: theirs to change.
    if (facts.resource?.planId && facts.planDestinationKinds.length > 0) {
        return { action: "propose", target };
    }
    // The plan Polaris made was deleted or detached: that was the operator's call.
    if (facts.createdBefore) return { action: "none", reason: "removed" };
    if (facts.namedPlanExists) return { action: "propose", target };
    return { action: "create", target };
}

/** What the plan Polaris makes for itself is called. */
export const OWN_PLAN_NAME = "Polaris data - daily";
