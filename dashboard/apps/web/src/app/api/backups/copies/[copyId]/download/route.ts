/**
 * Stream one copy back out, wherever it lives - the data dir, a bucket, a linked
 * Drive, or the game server's own disk.
 *
 * A Route Handler rather than a server action because actions buffer, and the
 * whole point of a backup is that it is too big to hold in memory. Admin-only: a
 * copy is a full snapshot of whatever it protects.
 *
 * Node runtime for the streams.
 */

import { openCopy } from "@/lib/backups/manage";
import { apiAdmin } from "@/lib/api-session";
import { downloadTicketHeaders } from "@/lib/download-ticket";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
    request: Request,
    context: { params: Promise<{ copyId: string }> }
): Promise<Response> {
    const user = await apiAdmin();
    if (user instanceof Response) return user;
    const { copyId } = await context.params;

    let opened;
    try {
        opened = await openCopy(user.id, copyId);
    } catch (error) {
        // The reason names a path or a driver; the log keeps it, the caller gets the status.
        console.error("polaris: a backup copy could not be opened:", error);
        return new Response("Not found", { status: 404 });
    }

    // The handle stays open for as long as the body is being read, and is closed
    // when the stream ends either way - a canceled download must not leave an
    // SFTP session or an SMB share held open.
    const body = opened.stream.pipeThrough(
        new TransformStream({
            flush: async () => {
                await opened.dispose().catch(() => undefined);
            }
        })
    );

    return new Response(body, {
        headers: {
            "Content-Type": "application/octet-stream",
            ...(opened.sizeBytes > 0 ? { "Content-Length": String(opened.sizeBytes) } : {}),
            // Says "this download has started" to the page that asked for it - see
            // `download-ticket`. Nothing at all when no ticket was sent.
            ...downloadTicketHeaders(request),
            "Content-Disposition": `attachment; filename="${opened.fileName.replace(/"/g, "")}"`
        }
    });
}
