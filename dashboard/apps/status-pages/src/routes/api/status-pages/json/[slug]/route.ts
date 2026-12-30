/** `GET /api/status-pages/json/<slug>`: what a public page says, as JSON. */

import { openView, shared } from "../../../../../lib/open-view";

export async function GET(
    _request: Request,
    context: { params: Promise<unknown> }
): Promise<Response> {
    const { slug } = (await context.params) as { slug?: string };
    const view = await openView(slug);
    if (view instanceof Response) return view;
    return new Response(JSON.stringify(view), {
        headers: shared("application/json; charset=utf-8")
    });
}
