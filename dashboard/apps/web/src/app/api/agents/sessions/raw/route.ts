/**
 * The bytes of a file of a session's checkout, for a viewer or a download.
 * Found as the person asking, like every other checkout read.
 *
 * Only images, audio, video and PDF are shown inline; everything else, HTML and
 * SVG included, is an opaque download.
 */

import { z } from "zod";
import { rangeOf } from "@/lib/http-range";
import { untrustedFileHeaders } from "@/lib/mime";
import { downloadTicketHeaders } from "@/lib/download-ticket";
import { requirePermission } from "@/lib/session";
import { sameOriginRead } from "@/lib/same-origin";
import { getSession } from "@/lib/agents/session-service";
import { openSessionBytes } from "@/lib/agents/session-raw";
import { passively } from "@/lib/agents/machine/passive";
import { safeCompareRef } from "@/lib/agents/session-changes";
import { inlineType } from "@/lib/polar/workbench/file-kind";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const query = z.object({
    sessionId: z.string().uuid(),
    path: z.string().min(1).max(1024),
    download: z.literal("1").optional(),
    /** A small preview in the thread, which wakes no sleeping machine. */
    thumb: z.literal("1").optional(),
    /** The file as it was at the base, for showing an image before and after. */
    version: z.literal("base").optional(),
    compare: z.string().max(250).refine(safeCompareRef).optional()
});

const STATUS = { missing: 404, tooLarge: 413, unavailable: 503 } as const;
const NO_STORE = { "cache-control": "no-store" };

export async function GET(request: Request): Promise<Response> {
    // i18n-ignore: a status body no screen shows
    if (!sameOriginRead(request)) return new Response("Forbidden", { status: 403 });
    const user = await requirePermission("agents.manage");
    const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) return new Response(null, { status: 400 });
    const { sessionId, path, download, thumb, version, compare } = parsed.data;
    if (!(await getSession(sessionId, user.id))) return new Response(null, { status: 404 });
    const open = () => openSessionBytes(sessionId, path, version ? { compare } : undefined);
    const file = await (thumb ? passively(open) : open());
    if (file.kind !== "file")
        return new Response(null, { status: STATUS[file.kind], headers: NO_STORE });

    const shown = download ? null : inlineType(path);
    const type = shown ?? "application/octet-stream";
    const name = path.slice(path.lastIndexOf("/") + 1);
    const asked = rangeOf(request.headers.get("range"), file.size);
    const headers = new Headers({
        "content-type": type,
        "content-disposition": `${shown ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`,
        "accept-ranges": "bytes",
        // The agent rewrites these files, so nothing is kept.
        "cache-control": "private, no-store",
        ...untrustedFileHeaders(type),
        ...downloadTicketHeaders(request)
    });
    if (asked === "unsatisfiable") {
        // Reading nothing lets go of the connection the size was read over.
        await (await file.read(0, -1)).cancel();
        headers.set("content-range", `bytes */${file.size}`);
        return new Response(null, { status: 416, headers });
    }
    const from = asked?.from ?? 0;
    const to = asked?.to ?? file.size - 1;
    if (asked) headers.set("content-range", `bytes ${from}-${to}/${file.size}`);
    headers.set("content-length", String(to - from + 1));
    return new Response(await file.read(from, to), { status: asked ? 206 : 200, headers });
}
