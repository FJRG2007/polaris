/** `GET /api/status-pages/widget/<slug>`: a script that draws the page's state. */

import { prisma } from "@polaris/db";
import { pageAddress } from "../../../../../lib/deliver";
import { statusCatalogs } from "../../../../../../messages";
import { STATE_COLOR, widgetScript } from "../../../../../model/embed";

import { openView, shared } from "../../../../../lib/open-view";

export async function GET(
    _request: Request,
    context: { params: Promise<unknown> }
): Promise<Response> {
    const { slug } = (await context.params) as { slug?: string };
    const view = await openView(slug);
    if (view instanceof Response) return view;
    const page = await prisma.statusPage.findFirst({
        where: { slug },
        select: { slug: true, customDomain: true, locale: true }
    });
    if (!page) return new Response(null, { status: 404 });
    const t = statusCatalogs.translator(page.locale === "es-ES" ? "es-ES" : "en-US", "statusPages");
    const script = widgetScript({
        url: await pageAddress(page),
        text: t(`page.headline.${view.state}`),
        color: STATE_COLOR[view.state]
    });
    return new Response(script, { headers: shared("text/javascript; charset=utf-8") });
}
