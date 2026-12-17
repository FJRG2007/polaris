/**
 * Streaming download. Reads a file through the connection's driver and streams it
 * to the client without buffering, honoring Range requests (206) so large files
 * and media scrubbing work. Node runtime because Prisma and the drivers need it.
 */

import { mimeForName, untrustedFileHeaders } from "@/lib/mime";
import { apiUser } from "@/lib/api-session";
import { recordAudit } from "@/lib/audit-service";
import { pipeThenDispose } from "@/lib/drive-stream";
import { sessionCan } from "@/lib/session";
import { baseName, normalizeRelPath } from "@polaris/core";
import {
    requireDriveDriver,
    underLock,
    DriveAccessError,
    DriveLockedError
} from "@/lib/drive-authz";
import { recentStat } from "@/lib/drive/range-reads";
import { downloadTicketCookie, validDownloadTicket } from "@/lib/download-ticket";
import { planRead, validatorHeaders, validatorsOf } from "@/lib/http-range";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The audit action a read of a file is recorded under. */
function readAction(
    inline: boolean,
    thumbnail: boolean,
    continuing: boolean,
    preload = false
): string {
    if (thumbnail) return "drive.thumbnail";
    // The preview fetching the next picture before anybody stepped to it. Not a
    // view: the view is recorded when it is shown.
    if (preload) return "drive.preload";
    if (continuing) return "drive.range";
    return inline ? "drive.view" : "drive.download";
}

export async function GET(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const url = new URL(request.url);
    const connectionId = url.searchParams.get("c");
    const rawPath = url.searchParams.get("p") ?? "";
    if (!connectionId) return new Response("Missing connection", { status: 400 });

    let path: string;
    try {
        path = normalizeRelPath(rawPath);
    } catch {
        return new Response("Invalid path", { status: 400 });
    }

    // The two checks are independent, so they are asked together rather than one
    // after the other: that is a database round trip off every read, a seek
    // included. Neither answer is remembered - the next request asks again - and
    // nothing is served until both have passed.
    const [may, opened] = await Promise.allSettled([
        sessionCan(user, "drive.read"),
        requireDriveDriver(user.id, connectionId, path, "download")
    ]);
    const driver = opened.status === "fulfilled" ? opened.value : null;
    if (may.status === "rejected" || !may.value) {
        await driver?.dispose().catch(() => undefined);
        if (may.status === "rejected") throw may.reason;
        return new Response("Forbidden", { status: 403 });
    }
    if (!driver) {
        const caught = (opened as PromiseRejectedResult).reason;
        if (caught instanceof DriveLockedError) return new Response("Locked", { status: 423 });
        if (caught instanceof DriveAccessError) return new Response("Forbidden", { status: 403 });
        throw caught;
    }
    // The driver holds a pooled session, so every exit from here has to give it
    // back: on a stream, when the last byte leaves (or the client walks away);
    // on anything else, now.
    let streaming = false;
    try {
        // A seek reuses the stat of the request a moment before it: the access
        // checks above have already run for this one.
        const stat = await recentStat(`${connectionId}\0${path}`, request.headers.has("range"), () =>
            driver.stat(path)
        );
        if (stat.kind !== "file") return new Response("Not a file", { status: 400 });

        // An inline request feeds an in-dashboard viewer (image/pdf/media); the default
        // is an attachment download. Both stream the same bytes and honor Range.
        // Either way the bytes are whatever somebody put on the storage, served
        // from this origin: an HTML or SVG file opened inline must not run as the
        // reader.
        const inline = url.searchParams.get("disposition") === "inline";

        // Looking at a file is not downloading it: the activity feed said
        // "Downloaded" under a picture somebody had only uploaded and previewed.
        // A view is recorded as one, because Recent lists what was opened. A
        // request for a later part of the file is the same open being played or
        // seeked, and a tile's frame out of a video is a thumbnail: both are
        // still recorded, under their own actions that neither the feed nor
        // Recent lists, so what the caller asks for never decides whether a
        // read leaves a record.
        const rangeHeader = request.headers.get("range");
        const validators = validatorsOf(stat.size, stat.modifiedAt);
        const plan = planRead(
            rangeHeader,
            request.headers.get("if-range"),
            Number(stat.size),
            validators
        );
        if (plan.kind === "unsatisfiable") {
            return new Response(null, {
                status: 416,
                headers: { "content-range": `bytes */${stat.size}`, "cache-control": "no-store" }
            });
        }
        const start = plan.kind === "partial" ? plan.range.from : 0;
        const continuing = start > 0;
        const thumbnail = inline && url.searchParams.get("purpose") === "thumbnail";
        const preload = inline && url.searchParams.get("purpose") === "preload";
        const note = recordAudit({
            actorId: user.id,
            action: readAction(inline, thumbnail, continuing, preload),
            targetType: "connection",
            targetId: connectionId,
            metadata: {
                path,
                size: stat.size.toString(),
                ...(continuing
                    ? { from: String(start), disposition: inline ? "inline" : "attachment" }
                    : {})
            }
        });
        // A player's first byte and every seek waited on this write before the
        // file was opened. Only a download proper is held for its record; a view
        // is written alongside the read, and one that fails is logged.
        if (inline || continuing) {
            void note.catch((error: unknown) =>
                console.warn("drive: a read was not recorded:", error)
            );
        } else {
            await note;
        }
        const contentType = stat.mime ?? mimeForName(baseName(path)) ?? "application/octet-stream";
        const headers = new Headers({
            "content-type": contentType,
            "accept-ranges": "bytes",
            ...validatorHeaders(validators),
            "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(baseName(path))}`,
            ...untrustedFileHeaders(contentType)
        });
        // A frame taken out of a video may be kept on the device, unless the file
        // is under an access lock: the tile cannot know, so the answer says.
        if (thumbnail && (await underLock(connectionId, path))) {
            headers.set("x-polaris-gated", "1");
        }
        // The page asked to be told when this began. A file on a share behind a
        // fresh connection can be many seconds before its first byte, and until
        // now the button that asked for it said nothing at all - see
        // `download-ticket`.
        const ticket = url.searchParams.get("dl");
        if (validDownloadTicket(ticket)) headers.append("set-cookie", downloadTicketCookie(ticket));

        if (plan.kind === "partial" && driver.capabilities.randomRead) {
            const { from, to } = plan.range;
            const stream = await driver.readStream(path, { start: from, end: to });
            headers.set("content-range", `bytes ${from}-${to}/${stat.size}`);
            headers.set("content-length", String(to - from + 1));
            streaming = true;
            return new Response(pipeThenDispose(stream, driver), { status: 206, headers });
        }

        const stream = await driver.readStream(path);
        headers.set("content-length", stat.size.toString());
        streaming = true;
        return new Response(pipeThenDispose(stream, driver), { status: 200, headers });
    } finally {
        if (!streaming) await driver.dispose();
    }
}
