/**
 * What the left rail may show for one organization: its name, and what the
 * reader is allowed to do in it.
 *
 * The rail no longer asks this: it is handed the same answer by the app shell on
 * the first load and by the organization's frame after that (`lib/orgs/org-nav`),
 * so the screens arrive with the page instead of after it. Kept for a tab still
 * running a build from before that, which asks here until it reloads.
 *
 * A handle that exists but is not this account's answers exactly as one that does
 * not, so this cannot be used to find out which organizations a Polaris has.
 */

import { apiUser } from "@/lib/api-session";
import { orgNavFor } from "@/lib/orgs/org-nav";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const { slug } = await params;
    const nav = await orgNavFor(user, slug);
    return nav ? Response.json(nav) : new Response(null, { status: 404 });
}
