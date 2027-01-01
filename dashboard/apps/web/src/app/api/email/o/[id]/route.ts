/** The image at the end of an email whose opens are counted. */

import { noteSeen } from "@/lib/mail-server/app-mail/records";
import { longId, openIsOurs } from "@/lib/mail-server/app-mail/keys";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
    const { id } = await params;
    const signature = new URL(request.url).searchParams.get("s") ?? "";
    if (request.method === "GET" && /^[0-9a-f]{32}$/.test(id) && openIsOurs(longId(id), signature))
        await noteSeen(longId(id), "open").catch(() => undefined);
    return new Response(PIXEL, { headers: { "content-type": "image/gif", "cache-control": "no-store" } });
}
