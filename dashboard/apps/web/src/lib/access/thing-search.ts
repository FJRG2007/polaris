/**
 * Things a person may hand to one somebody, found by name: an organization's
 * from a member's sheet or an invitation's preset, and the ones no organization
 * owns from an instance invite. Only what the reader may share - the same check
 * each thing's own share dialog makes - and worded for them.
 */

import * as core from "@polaris/core";
import type { SessionUser } from "@/lib/session";
import { findOrgThings } from "@/lib/access/org-resources";
import { requireMayShare } from "@/lib/access/sharing-service";
import { capabilityWords, wordGrants } from "@/lib/access/grant-words";

/** One thing that can be handed over, worded for the reader. */
export interface ShareableThing {
    readonly subject: string;
    readonly subjectId: string;
    readonly name: string;
    readonly kind: string;
    /** The capabilities it can be shared with, weakest first, worded. */
    readonly capabilities: readonly { value: string; label: string }[];
}

/** The things whose name contains `term` in this scope (an organization, or
 *  null for those no organization owns) that `reader` may share with a person.
 *  Bounded per kind and filtered in the database. */
export async function findShareableThings(
    reader: SessionUser,
    orgId: string | null,
    term: string
): Promise<ShareableThing[]> {
    const found = await findOrgThings(orgId, term);
    const shareable = (
        await Promise.all(
            found.map(async (thing) =>
                core.isGrantSubject(thing.subject) &&
                core.subjectPrincipals(thing.subject).includes("user") &&
                (await requireMayShare(reader, thing.subject, thing.subjectId).then(
                    () => true,
                    () => false
                ))
                    ? [thing]
                    : []
            )
        )
    ).flat();
    const worded = await wordGrants(shareable.map((thing) => ({ ...thing, capability: "" })));
    const words = await capabilityWords();
    return worded.map((thing) => ({
        subject: thing.subject,
        subjectId: thing.subjectId,
        name: thing.name ?? "",
        kind: thing.kind,
        capabilities: core
            .grantCapabilities(thing.subject as core.GrantSubject)
            .map((value) => ({ value, label: words(value) }))
    }));
}
