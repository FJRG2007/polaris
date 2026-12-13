/**
 * People and organizations together, for the one picker (`DirectoryPicker`).
 *
 * Who may be offered is the caller's question and arrives as arguments: the
 * organizations the action allows (already permission-checked by the caller,
 * so this never widens them) and whether people are a valid target at all. Who
 * may be FOUND is not the caller's question: people come from the same search
 * every other field uses (`peopleMatching`), so privacy settings, blocks and
 * the operator's discovery policy hold here exactly as they do anywhere, and an
 * email address finds somebody only when typed whole.
 *
 * The whole lookup - people and organizations - is one guarded lookup, counted
 * once and judged once by the enumeration guard.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { peopleMatching } from "@/lib/people-search";
import { guardedLookup, type LookupCaller, type LookupScope } from "@/lib/people/lookup-guard";

export interface DirectoryScope {
    /** Where the lookup came from, for the guard's audit entry. */
    readonly scope: LookupScope;
    /** Whether people may be offered. */
    readonly people: boolean;
    /** Ids of the organizations the action allows. Empty or absent: none. */
    readonly orgIds?: readonly string[];
    /** People who must not be offered (the caller is always left out). */
    readonly excludeUserIds?: readonly string[];
    /** Why each person cannot be picked here, when the action decides some
     *  cannot; returned beside them so the picker shows them disabled. */
    readonly unavailable?: (userIds: readonly string[]) => Promise<Map<string, string>>;
    readonly limit?: number;
}

/** Organizations by part of their name or handle, among the allowed ones. */
async function orgsMatching(
    term: string,
    orgIds: readonly string[],
    limit: number
): Promise<core.DirectoryEntry[]> {
    if (orgIds.length === 0) return [];
    const handle = term.replace(/^@/, "");
    const rows = await prisma.organization.findMany({
        where: {
            id: { in: [...orgIds] },
            OR: [
                { name: { contains: term, mode: "insensitive" } },
                { slug: { contains: handle.toLowerCase() } }
            ]
        },
        select: { id: true, name: true, slug: true, image: true },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: limit
    });
    return rows.map((org) => ({
        kind: "org",
        id: org.id,
        name: org.name,
        handle: org.slug,
        image: org.image
    }));
}

export async function searchDirectory(
    caller: LookupCaller,
    query: string,
    scope: DirectoryScope
): Promise<core.DirectoryEntry[]> {
    const term = query.trim();
    if (term.length < core.DIRECTORY_SEARCH_MIN) return [];
    const limit = Math.min(Math.max(scope.limit ?? core.DIRECTORY_SEARCH_LIMIT, 1), 20);
    const normalized = core.normalizeLookupTerm(term);
    return guardedLookup(
        caller,
        { scope: scope.scope, term: normalized.value },
        async () => {
            const excluded = new Set(scope.excludeUserIds ?? []);
            const [found, orgs] = await Promise.all([
                scope.people
                    ? peopleMatching(caller, term, {
                          reachableOnly: false,
                          limit: limit + excluded.size
                      })
                    : Promise.resolve({ people: [], withheld: 0 }),
                // An address never names an organization.
                normalized.kind === "email"
                    ? Promise.resolve([])
                    : orgsMatching(term, scope.orgIds ?? [], limit)
            ]);
            const people = found.people
                .filter((person) => !excluded.has(person.id))
                .slice(0, limit);
            const refused =
                scope.unavailable && people.length > 0
                    ? await scope.unavailable(people.map((person) => person.id))
                    : new Map<string, string>();
            const entries: core.DirectoryEntry[] = people.map((person) => ({
                kind: "user",
                id: person.id,
                name: person.name,
                handle: person.username,
                image: person.image,
                ...(refused.has(person.id) ? { unavailable: refused.get(person.id) } : {})
            }));
            return [...entries, ...orgs].slice(0, limit);
        },
        (entries) => entries.length > 0
    );
}
