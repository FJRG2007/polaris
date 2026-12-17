/**
 * Finding an organization to share a file with.
 *
 * The same rule as people (`people-search.ts`), applied to organizations:
 * **nothing is listed.** An empty box and a single letter answer with nothing,
 * because a picker that fills itself with every organization on the instance is a
 * directory of who is organized into what, and an instance is not always a
 * company where everybody may know everybody.
 *
 * What a search may match:
 *  - the organizations the searcher is on the roster of, by part of their name or
 *    handle - the way a friend autocompletes, because they already know them;
 *  - any other organization only by its whole handle (`/o/<handle>`, which is
 *    already public in its URL), and only while the operator's discovery policy
 *    allows finding somebody by their whole handle (`usernameExact`, the same
 *    switch the people search reads). Never by name: names are not unique, and a
 *    name match on strangers is a partial directory with extra steps.
 *
 * Only the id, name and handle come back. No member counts, no owner, no image.
 * Bounded by `ORG_SHARE_SEARCH_LIMIT`.
 */

import { prisma } from "@polaris/db";
import { like } from "@/lib/db-like";
import { discoveryPolicy } from "@/lib/people-search";
import { rosterOrgIds } from "@/lib/external-sharing";
import { ORG_SHARE_SEARCH_LIMIT, ORG_SHARE_SEARCH_MIN, type FoundOrg } from "@polaris/core";

export async function findShareOrgs(viewerId: string, query: string): Promise<FoundOrg[]> {
    const term = query.trim();
    if (term.length < ORG_SHARE_SEARCH_MIN) return [];
    const handle = term.replace(/^@/, "").toLowerCase();

    const [mine, policy] = await Promise.all([rosterOrgIds(viewerId), discoveryPolicy()]);
    const select = { id: true, name: true, slug: true } as const;

    const [own, exact] = await Promise.all([
        mine.length === 0
            ? []
            : prisma.organization.findMany({
                  where: {
                      id: { in: mine },
                      OR: [{ name: like(term) }, { slug: like(handle) }]
                  },
                  select,
                  orderBy: { name: "asc" },
                  take: ORG_SHARE_SEARCH_LIMIT
              }),
        policy.usernameExact && handle.length >= ORG_SHARE_SEARCH_MIN
            ? prisma.organization.findUnique({ where: { slug: handle }, select })
            : null
    ]);

    const seen = new Set<string>();
    const out: FoundOrg[] = [];
    for (const org of [...(exact ? [exact] : []), ...own]) {
        if (seen.has(org.id)) continue;
        seen.add(org.id);
        out.push(org);
    }
    return out.slice(0, ORG_SHARE_SEARCH_LIMIT);
}
