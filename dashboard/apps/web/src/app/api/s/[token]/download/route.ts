/**
 * Public share download. Serves bytes for a share link with no session: the
 * token is the credential. Enforced on every hit, in order: the share exists and
 * is usable (unexpired, unrevoked, under its cap); the password gate is satisfied
 * (unlock cookie); the requested path stays inside the shared subtree; and the
 * download is counted atomically so a cap can never be exceeded under concurrency.
 * Node runtime because Prisma and the drivers need it.
 */

import { baseName } from "@polaris/core";
import { mimeForName, untrustedFileHeaders } from "@/lib/mime";
import { pipeThenDispose } from "@/lib/drive-stream";
import { gateShareRequest } from "@/lib/share-access";
import { getDriverForConnection } from "@/lib/storage-service";
import { logShareAccess, registerDownload, resolveWithinShare } from "@/lib/share-service";
import { downloadTicketHeaders } from "@/lib/download-ticket";
import { drawsItsOwnFrame } from "@/lib/drive-thumbnail-kind";
import { planRead, validatorHeaders, validatorsOf } from "@/lib/http-range";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
    request: Request,
    { params }: { params: Promise<{ token: string }> }
): Promise<Response> {
    const { token } = await params;
    const gate = await gateShareRequest(token, "download");
    if (!gate.ok) return new Response(gate.reason, { status: gate.status });

    const { share, ip, ipHash, userAgentHash } = gate;
    const deny = (status: number, reason: string) => {
        void logShareAccess({
            shareId: share.id,
            action: "download",
            reason,
            ip,
            ipHash,
            userAgentHash
        });
        return new Response(reason, { status });
    };

    // An inline request is a browser preview; an attachment request is a download.
    // Each is gated by its own permission so a share can allow one without the other.
    const inline = new URL(request.url).searchParams.get("disposition") === "inline";
    if (inline && !share.allowPreview) return deny(403, "preview_disabled");
    if (!inline && !share.allowDownload) return deny(403, "downloads_disabled");

    const requested = new URL(request.url).searchParams.get("p");
    const target = resolveWithinShare(share.path, requested);
    if (target === null) return deny(400, "path_outside_share");

    // A grid tile taking one frame out of a video: the browser reads a few
    // ranges of the file to draw it, and none of them is somebody downloading or
    // watching it - so they are neither counted nor logged. Only a preview of a
    // video asks this way, and never on a link with a download cap, where an
    // uncounted read would be a way around the cap; that tile keeps its icon.
    const frame = new URL(request.url).searchParams.get("purpose") === "thumbnail";
    if (frame && (!inline || !drawsItsOwnFrame(target) || share.maxDownloads !== null)) {
        return new Response(null, { status: 404 });
    }

    const driver = await getDriverForConnection(share.connectionId);
    let disposed = false;
    try {
        const stat = await driver.stat(target);
        if (stat.kind !== "file") return deny(400, "not_a_file");

        const validators = validatorsOf(stat.size, stat.modifiedAt);
        const plan = planRead(
            request.headers.get("range"),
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

        // A later part of a file played in the preview is the same open being
        // seeked, not another download: counting each drag of the bar filled the
        // log with one "download" per seek. Only on a link with no cap and only
        // for a preview - on a capped link or an attachment every read counts,
        // or asking for "bytes=1-" would be a way around the cap.
        const continuing =
            inline &&
            share.maxDownloads === null &&
            plan.kind === "partial" &&
            plan.range.from > 0;
        if (!frame && !continuing) {
            // Count the download atomically before streaming; if the cap was hit
            // by a concurrent request this returns false and we serve nothing.
            if (!(await registerDownload(share.id))) return deny(410, "exhausted");
            await logShareAccess({
                shareId: share.id,
                action: "download",
                ip,
                ipHash,
                userAgentHash
            });
        }

        const contentType =
            stat.mime ?? mimeForName(baseName(target)) ?? "application/octet-stream";
        const responseHeaders = new Headers({
            "content-type": contentType,
            // A visitor on an upload link chooses what lands here, and an SVG or
            // HTML file previewed inline would run its script on this origin.
            ...untrustedFileHeaders(contentType),
            "accept-ranges": "bytes",
            ...validatorHeaders(validators),
            // Says "this download has started" to the page that asked for it - see
            // `download-ticket`. Nothing at all when no ticket was sent.
            ...downloadTicketHeaders(request),
            "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(baseName(target))}`
        });

        if (plan.kind === "partial" && driver.capabilities.randomRead) {
            const { from, to } = plan.range;
            const stream = await driver.readStream(target, { start: from, end: to });
            responseHeaders.set("content-range", `bytes ${from}-${to}/${stat.size}`);
            responseHeaders.set("content-length", String(to - from + 1));
            // The stream owns the driver's lifetime now; dispose when it ends.
            disposed = true;
            return new Response(pipeThenDispose(stream, driver), {
                status: 206,
                headers: responseHeaders
            });
        }

        const stream = await driver.readStream(target);
        responseHeaders.set("content-length", stat.size.toString());
        disposed = true;
        return new Response(pipeThenDispose(stream, driver), {
            status: 200,
            headers: responseHeaders
        });
    } catch {
        return deny(500, "read_failed");
    } finally {
        if (!disposed) await driver.dispose();
    }
}
