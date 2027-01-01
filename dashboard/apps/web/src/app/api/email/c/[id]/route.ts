/**
 * A link in an email an application sent with its clicks counted. The address it leads
 * to is signed, so this only ever goes where the email said; and it goes there whether
 * or not the click could be written down.
 */

import { noteSeen } from "@/lib/mail-server/app-mail/records";
import { clickIsOurs, longId } from "@/lib/mail-server/app-mail/keys";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
    const { id } = await params;
    const query = new URL(request.url).searchParams;
    const url = query.get("u") ?? "";
    if (
        !/^[0-9a-f]{32}$/.test(id) ||
        !/^https?:\/\//i.test(url) ||
        !URL.canParse(url) ||
        !clickIsOurs(longId(id), url, query.get("s") ?? "")
    )
        return new Response("Not found", { status: 404 });
    // A HEAD is a scanner looking, not somebody following it.
    if (request.method === "GET") await noteSeen(longId(id), "click").catch(() => undefined);
    return new Response(null, {
        status: 302,
        headers: { location: new URL(url).href, "cache-control": "no-store", "referrer-policy": "no-referrer" }
    });
}
