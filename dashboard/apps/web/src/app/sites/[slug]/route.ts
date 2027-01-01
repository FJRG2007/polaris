/**
 * A published site at its address. The reader's cookie says who they are here;
 * the page itself runs sandboxed, with an origin that is not Polaris's
 * (`SITE_CSP`). `?v=N` is the owner's preview of one version.
 */

import { z } from "zod";
import { guardedUser } from "@/lib/session";
import { SITE_CSP } from "@/lib/polar/sites/rules";
import { countVisit, openSite } from "@/lib/polar/sites/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const slugSchema = z.string().regex(/^[a-z0-9-]{1,64}$/);
const versionSchema = z.coerce.number().int().min(1).max(1_000_000).nullable();

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
    const slug = slugSchema.safeParse((await params).slug);
    const asked = new URL(request.url).searchParams.get("v");
    const version = versionSchema.safeParse(asked);
    const user = await guardedUser({ touch: false }).catch(() => null);
    const site =
        slug.success && version.success
            ? await openSite(slug.data, user?.id ?? null, asked === null ? null : version.data)
            : null;
    if (!site) {
        // i18n-ignore: a bare status body, the same for a site that does not exist
        return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
    }
    if (!site.owner) {
        await countVisit(site.id).catch((error: unknown) =>
            console.warn(`polaris: a visit to site ${site.id} was not counted:`, error)
        );
    }
    return new Response(site.html, {
        headers: {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": SITE_CSP,
            "referrer-policy": "no-referrer",
            "x-content-type-options": "nosniff",
            "cache-control": "private, no-store"
        }
    });
}
