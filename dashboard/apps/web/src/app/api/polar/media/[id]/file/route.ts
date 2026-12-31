/**
 * GET: the file of one of this person's videos, with byte ranges, which a
 * player needs to seek and Safari needs to play at all. `?download=1` saves it.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { mediaFile } from "@/lib/polar/media/service";
import { pipeThenDispose } from "@/lib/drive-stream";
import { downloadTicketHeaders } from "@/lib/download-ticket";
import { driverForTarget, LOCAL_TARGET } from "@/lib/storage-target";
import { mediaCaller, mediaRefused } from "../../reply";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The bytes a `Range` header asks for, "whole" without one, null when the
 *  file has none of them. Pure. */
export function byteRange(
    header: string | null,
    size: number
): { from: number; to: number } | "whole" | null {
    const found = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
    if (!found || (!found[1] && !found[2])) return "whole";
    const from = found[1] ? Number(found[1]) : Math.max(0, size - Number(found[2]));
    const to = found[1] && found[2] ? Math.min(Number(found[2]), size - 1) : size - 1;
    return from <= to && from < size ? { from, to } : null;
}

export async function GET(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
    const user = await mediaCaller(false);
    if (user instanceof NextResponse) return user;
    const id = z.string().uuid().safeParse((await params).id);
    if (!id.success) return NextResponse.json({ error: "not_found" }, { status: 404 });
    try {
        const file = await mediaFile(user.id, id.data);
        if (!file) return NextResponse.json({ error: "not_found" }, { status: 404 });
        const driver = await driverForTarget(file.connectionId ?? LOCAL_TARGET, "polar");
        const asked = byteRange(request.headers.get("range"), file.size);
        const download = new URL(request.url).searchParams.has("download");
        const headers = new Headers({
            "content-type": file.mediaType,
            "content-disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; sandbox",
            "cache-control": "private, max-age=3600",
            "accept-ranges": "bytes",
            ...downloadTicketHeaders(request)
        });
        if (asked === null) {
            await driver.dispose().catch(() => undefined);
            headers.set("content-range", `bytes */${file.size}`);
            return new Response(null, { status: 416, headers });
        }
        const part = asked !== "whole" && driver.capabilities.randomRead ? asked : null;
        const stream = await driver.readStream(
            file.path,
            part ? { start: part.from, end: part.to } : undefined
        );
        headers.set("content-length", String(part ? part.to - part.from + 1 : file.size));
        if (part) headers.set("content-range", `bytes ${part.from}-${part.to}/${file.size}`);
        return new Response(pipeThenDispose(stream, driver), {
            status: part ? 206 : 200,
            headers
        });
    } catch (error) {
        return mediaRefused(error);
    }
}
