/**
 * Who the organization's invite field suggests while somebody types.
 *
 * Any account on this instance, found by part of its name or username - the
 * way a repository's "add people" field works - and by an email address only
 * when the whole address is typed, so an address is never spelled out a prefix
 * at a time. Each account's own say still applies (`findableBy`): somebody who
 * hid themselves from being found, or blocked the person searching (or was
 * blocked by them), is not suggested. People already on the roster or already
 * asked come back marked, so the field can show them disabled.
 *
 * The caller checks the searcher may invite in this organization. Server-only.
 */

import * as core from "@polaris/core";
import type { Prisma } from "@polaris/db";
import { findableBy } from "@/lib/people-search";
import { guardedLookup } from "@/lib/people/lookup-guard";
import { prisma, VISIBLE_USER } from "@polaris/db";
import { like } from "@/lib/rich-text/mention-service";
import { DEFAULT_DISCOVERY_POLICY, type DiscoveryPolicy } from "@/lib/discovery-policy";

export interface InviteCandidate {
    readonly id: string;
    readonly name: string;
    readonly username: string | null;
    readonly image: string | null;
    /** `member`: on the roster (or its owner); `invited`: asked and not yet
     *  answered; null: can be invited. */
    readonly status: "member" | "invited" | null;
}

/** The invite field matches strangers by part of a name or username, and by a
 *  whole email address. Never a phone number: nobody types one here. */
const INVITE_POLICY: DiscoveryPolicy = {
    ...DEFAULT_DISCOVERY_POLICY,
    usernameExact: true,
    usernamePartial: true,
    namePartial: true,
    emailExact: true,
    phoneExact: false
};

/** The accounts a term may match, by the rule above. */
export function inviteMatches(term: string): Prisma.UserWhereInput[] {
    if (core.isEmailIdentifier(term)) {
        const address = term.toLowerCase();
        return [
            { email: address },
            { emails: { some: { email: address, verifiedAt: { not: null } } } }
        ];
    }
    const handle = term.replace(/^@/, "").toLowerCase();
    return [
        ...(handle.length >= core.ORG_INVITE_SEARCH_MIN ? [{ username: like(handle) }] : []),
        { name: like(term) }
    ];
}

export async function findInviteCandidates(
    orgId: string,
    viewer: { id: string },
    query: string,
    limit = core.ORG_INVITE_SEARCH_LIMIT
): Promise<InviteCandidate[]> {
    const term = query.trim();
    if (term.length < core.ORG_INVITE_SEARCH_MIN) return [];
    return guardedLookup(
        viewer,
        { scope: "invite", term: core.normalizeLookupTerm(term).value },
        () => candidatesFor(orgId, viewer, term, limit),
        (found) => found.length > 0
    );
}

async function candidatesFor(
    orgId: string,
    viewer: { id: string },
    term: string,
    limit: number
): Promise<InviteCandidate[]> {
    const found = await prisma.user.findMany({
        where: { id: { not: viewer.id }, ...VISIBLE_USER, OR: inviteMatches(term) },
        select: { id: true, name: true, username: true, image: true },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        // Room for the ones privacy keeps back, still bounded.
        take: Math.min(limit * 4, 40)
    });
    if (found.length === 0) return [];
    const ids = found.map((person) => person.id);
    const [findable, org, members, invited] = await Promise.all([
        findableBy(viewer.id, ids, { term, friends: [], policy: INVITE_POLICY }),
        prisma.organization.findUnique({ where: { id: orgId }, select: { ownerId: true } }),
        prisma.organizationMember.findMany({
            where: { orgId, userId: { in: ids } },
            select: { userId: true }
        }),
        prisma.organizationInvitation.findMany({
            where: { orgId, userId: { in: ids } },
            select: { userId: true }
        })
    ]);
    const onRoster = new Set([...members.map((row) => row.userId), ...(org ? [org.ownerId] : [])]);
    const asked = new Set(invited.map((row) => row.userId));
    return found
        .filter((person) => findable.has(person.id))
        .slice(0, limit)
        .map((person) => ({
            id: person.id,
            name: person.name || (person.username ? `@${person.username}` : ""),
            username: person.username,
            image: person.image,
            status: onRoster.has(person.id) ? "member" : asked.has(person.id) ? "invited" : null
        }));
}
