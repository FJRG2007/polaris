/**
 * `GET /api/status-pages/access/<slug>?key=`: the link mailed to an allowed
 * address. A valid, unexpired key becomes the visitor's pass.
 */

import { prisma } from "@polaris/db";
import { pageAddress } from "../../../../../lib/deliver";
import { grantPass, passValid } from "../../../../../lib/access";
import { SLUG_PATTERN } from "../../../../../model/schemas";

export async function GET(
    request: Request,
    context: { params: Promise<unknown> }
): Promise<Response> {
    const { slug } = (await context.params) as { slug?: string };
    if (!slug || !SLUG_PATTERN.test(slug)) return new Response(null, { status: 404 });
    const page = await prisma.statusPage.findFirst({
        where: { slug, published: true, access: "allowlist" },
        select: { id: true, slug: true, customDomain: true, accessSecret: true }
    });
    const key = new URL(request.url).searchParams.get("key") ?? undefined;
    if (!page || !passValid(key, page.accessSecret, page.id)) {
        return new Response(null, { status: 404 });
    }
    await grantPass(page.id, page.accessSecret);
    return new Response(null, {
        status: 303,
        headers: { location: await pageAddress(page), "referrer-policy": "no-referrer" }
    });
}
