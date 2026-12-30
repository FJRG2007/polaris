/**
 * One-click unsubscribe (RFC 8058): a mail client POSTs here. The token is the
 * credential. A GET changes nothing, so a scanner that follows the link cannot
 * unsubscribe anybody.
 */

import { unsubscribe } from "../../../../../lib/subscriptions";
import { tokenInput } from "../../../../../model/subscriptions";

export async function POST(
    _request: Request,
    context: { params: Promise<unknown> }
): Promise<Response> {
    const parsed = tokenInput.safeParse(await context.params);
    if (!parsed.success) return new Response(null, { status: 404 });
    await unsubscribe(parsed.data.token);
    return new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
}
