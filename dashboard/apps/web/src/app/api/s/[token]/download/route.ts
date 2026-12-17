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
import { gateShareRequest, type ShareVisitor } from "@/lib/share-access";
import { getDriverForConnection } from "@/lib/storage-service";
import { logShareAccess, registerDownload, resolveWithinShare } from "@/lib/share-service";
import { downloadTicketHeaders } from "@/lib/download-ticket";
import { drawsItsOwnFrame } from "@/lib/drive-thumbnail-kind";
import {
    continuePlayback,
    countPlayback,
    playbackCounted,
    recentStat
} from "@/lib/drive/range-reads";
import { planRead, validatorHeaders, validatorsOf } from "@/lib/http-range";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What one visitor's playback of one file is remembered under, or null for a
 *  visitor who cannot be told from another. */
function playbackOf(
    { share, ipHash, userAgentHash }: ShareVisitor,
    target: string | null
): string | null {
    return ipHash && target !== null ? `${share.id}\0${ipHash}\0${userAgentHash}\0${target}` : null;
}

export async function GET(
    request: Request,
    { params }: { params: Promise<{ token: string }> }
): Promise<Response> {
    const { token } = await params;
    const url = new URL(request.url);
    // An inline request is a browser preview; an attachment request is a download.
    // Each is gated by its own permission so a share can allow one without the other.
    const inline = url.searchParams.get("disposition") === "inline";
    const requested = url.searchParams.get("p");

    const gate = await gateShareRequest(token, "download", (asking) => {
        if (!inline || !request.headers.has("range")) return false;
        const playback = playbackOf(asking, resolveWithinShare(asking.share.path, requested));
        return playback !== null && playbackCounted(playback);
    });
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

    if (inline && !share.allowPreview) return deny(403, "preview_disabled");
    if (!inline && !share.allowDownload) return deny(403, "downloads_disabled");

    const target = resolveWithinShare(share.path, requested);
    if (target === null) return deny(400, "path_outside_share");

    // A grid tile taking one frame out of a video: the browser reads a few
    // ranges of the file to draw it, and none of them is somebody downloading or
    // watching it - so they are neither counted nor logged. Only a preview of a
    // video asks this way, and never on a link with a download cap, where an
    // uncounted read would be a way around the cap; that tile keeps its icon.
    const frame = url.searchParams.get("purpose") === "thumbnail";
    if (frame && (!inline || !drawsItsOwnFrame(target) || share.maxDownloads !== null)) {
        return new Response(null, { status: 404 });
    }

    const driver = await getDriverForConnection(share.connectionId);
    let disposed = false;
    try {
        const stat = await recentStat(`${share.connectionId}\0${target}`, request.headers, () =>
            driver.stat(target)
        );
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

        // A player opens a file and then seeks, and each seek is a range request:
        // counting every one spent a capped link on a single playback. A preview
        // that carries a `Range` is not counted again while this visitor is
        // playing this file, having spent a download on it. On a link with no cap
        // to spend, one for a later part of the file is not counted either, but
        // one from a visitor who has not opened the file is still logged.
        // Anything else is counted - a request with no `Range`, an attachment, a
        // visitor not seen before on a capped link - so a header cannot be used
        // to get downloads the cap would have refused.
        const playback = playbackOf({ share, ipHash, userAgentHash }, target);
        const partial = inline && !frame && plan.kind === "partial";
        const continuing = partial && playback !== null && playbackCounted(playback);
        const seeking = partial && share.maxDownloads === null && plan.range.from > 0;
        if (continuing) {
            continuePlayback(playback);
        } else if (seeking) {
            const seeks = playback && `${playback}\0seek`;
            if (!seeks || !playbackCounted(seeks)) {
                if (seeks) countPlayback(seeks);
                await logShareAccess({
                    shareId: share.id,
                    action: "download",
                    ip,
                    ipHash,
                    userAgentHash
                });
            }
        } else if (!frame) {
            // Count the download atomically before streaming; if the cap was hit
            // by a concurrent request this returns false and we serve nothing.
            if (!(await registerDownload(share.id))) return deny(410, "exhausted");
            if (inline && playback) countPlayback(playback);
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

        const playing = () => {
            if (inline && playback) continuePlayback(playback);
        };
        if (plan.kind === "partial" && driver.capabilities.randomRead) {
            const { from, to } = plan.range;
            const stream = await driver.readStream(target, { start: from, end: to });
            responseHeaders.set("content-range", `bytes ${from}-${to}/${stat.size}`);
            responseHeaders.set("content-length", String(to - from + 1));
            // The stream owns the driver's lifetime now; dispose when it ends.
            disposed = true;
            return new Response(pipeThenDispose(stream, driver, playing), {
                status: 206,
                headers: responseHeaders
            });
        }

        const stream = await driver.readStream(target);
        responseHeaders.set("content-length", stat.size.toString());
        disposed = true;
        return new Response(pipeThenDispose(stream, driver, playing), {
            status: 200,
            headers: responseHeaders
        });
    } catch {
        return deny(500, "read_failed");
    } finally {
        if (!disposed) await driver.dispose();
    }
}
