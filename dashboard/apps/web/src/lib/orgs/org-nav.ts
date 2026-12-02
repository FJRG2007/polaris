/**
 * What the left rail may show for one organization: its name, and what the
 * reader is allowed to do in it. Answered on the server, by the app shell on the
 * first load and by the organization's own frame after it, so the screens a
 * reader may open are in the rail from the first paint rather than added to it
 * once a request comes back.
 *
 * A handle that exists but is not this account's answers exactly as one that does
 * not, so this cannot be used to find out which organizations a Polaris has.
 */

import type { OrgNav } from "@/components/rail-nav-seed";
import { canDeleteOrg, getOrg, orgIdForSlug, resolveOrgAccess } from "@/lib/orgs/org-service";

interface OrgNavActor {
    readonly id: string;
    readonly isAdmin: boolean;
}

/** The rail for an organization whose access was already resolved. */
export async function orgNavOf(
    actor: OrgNavActor,
    org: { readonly id: string; readonly name: string },
    permissions: readonly string[]
): Promise<OrgNav> {
    const canDelete = await canDeleteOrg({ id: actor.id, isAdmin: actor.isAdmin }, org.id);
    return { name: org.name, permissions: [...permissions], canDelete };
}

/** The rail for one organization as this reader may see it, or null. */
export async function orgNavFor(actor: OrgNavActor, slug: string): Promise<OrgNav | null> {
    const orgId = await orgIdForSlug(slug.toLowerCase());
    if (!orgId) return null;
    const access = await resolveOrgAccess({ id: actor.id, isAdmin: actor.isAdmin }, orgId);
    if (!access) return null;
    const org = await getOrg(orgId);
    if (!org) return null;
    return orgNavOf(actor, { id: orgId, name: org.name }, access.permissions);
}
