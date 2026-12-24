/**
 * Public share upload (drop box). Streams the request body into the shared folder
 * with no session - the token is the credential, gated exactly like the download
 * route, and the share must have `allowUpload`. The destination is resolved inside
 * the shared subtree so a request can never write outside it, and parent folders
 * are created as needed. Node runtime because the drivers need it; Server Actions
 * are avoided here because they buffer the body.
 */

import { claimUploadPath, replaceWithStaged } from "@/lib/upload-naming";
import { cappedStream, TOO_LARGE } from "@/lib/stream-cap";
import { recordItemCreator } from "@/lib/drive-meta-service";
import { reserveUpload } from "@/lib/drive/limits-service";
import { gateShareRequest } from "@/lib/share-access";
import { baseName, normalizeRelPath } from "@polaris/core";
import { getDriverForConnection } from "@/lib/storage-service";
import { invalidateFolderSizes } from "@/lib/drive-folder-size";
import { logShareAccess, resolveWithinShare } from "@/lib/share-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(
    request: Request,
    { params }: { params: Promise<{ token: string }> }
): Promise<Response> {
    const { token } = await params;
    const gate = await gateShareRequest(token, "upload");
    if (!gate.ok) return new Response(gate.reason, { status: gate.status });

    const { share, ip, ipHash, userAgentHash } = gate;
    if (!share.allowUpload) return new Response("uploads_disabled", { status: 403 });
    if (!request.body) return new Response("empty_body", { status: 400 });

    const url = new URL(request.url);
    const rawPath = url.searchParams.get("p") ?? "";
    const name = url.searchParams.get("name");
    if (!name) return new Response("missing_name", { status: 400 });

    let target: string;
    try {
        target = normalizeRelPath(rawPath ? `${rawPath}/${name}` : name);
    } catch {
        return new Response("invalid_path", { status: 400 });
    }
    // The destination (and thus its parents) must stay inside the shared subtree.
    if (resolveWithinShare(share.path, target) === null) {
        return new Response("path_outside_share", { status: 400 });
    }

    // Held to the share owner's Drive limits, as the bytes are counted for them
    // (like a drop point's anonymous uploads): whoever has the link cannot fill
    // the owner's storage past what the owner may hold. A file the link may
    // overwrite is replaced in place, so what it counted for the owner comes
    // back. The room is held for this upload until it has landed and been
    // counted.
    const declared = Number(request.headers.get("content-length") ?? "");
    const reservation = await reserveUpload(share.ownerId, {
        ...(share.allowOverwrite ? { connectionId: share.connectionId, path: target } : {}),
        declared: Number.isFinite(declared) && declared > 0 ? declared : null
    });
    if (reservation.refused) return new Response(TOO_LARGE, { status: 413 });
    const body =
        reservation.maxBytes === null
            ? request.body
            : cappedStream(request.body, reservation.maxBytes);

    const driver = await getDriverForConnection(share.connectionId).catch(
        async (caught: unknown) => {
            await reservation.release();
            throw caught;
        }
    );
    try {
        // A folder upload sends nested names (a/b/file.txt); ensure the parent dirs
        // exist before writing. mkdir on an existing dir is ignored.
        const segments = target.split("/");
        segments.pop();
        let dir = "";
        for (const segment of segments) {
            dir = dir ? `${dir}/${segment}` : segment;
            try {
                await driver.mkdir(dir);
            } catch {
                // Already exists (or the driver made it implicitly); keep going.
            }
        }
        // Uploading is not permission to destroy: whoever holds this link cannot see
        // the folder, so a name that collides is somebody else's file, not a version
        // of their own. The name is claimed before the transfer and a collision is
        // numbered, unless the owner explicitly allowed replacing what is there.
        const staged = await claimUploadPath(driver, target);
        const destination = share.allowOverwrite ? target : staged;
        let stat;
        try {
            stat = await driver.writeStream(staged, body);
        } catch (error) {
            // A failed transfer leaves no half-written file behind under a name that
            // reads as a complete document. The file it was going to replace is
            // untouched: nothing moves onto it until the bytes are all here.
            await driver.delete(staged).catch(() => undefined);
            throw error;
        }
        await replaceWithStaged(driver, staged, destination);
        await recordItemCreator(share.connectionId, destination, share.ownerId, stat.size);
        await invalidateFolderSizes(share.connectionId, destination);
        void logShareAccess({ shareId: share.id, action: "upload", ip, ipHash, userAgentHash });
        return Response.json({
            ok: true,
            path: stat.path,
            name: baseName(destination),
            size: stat.size.toString()
        });
    } catch (error) {
        if (error instanceof Error && error.message === TOO_LARGE)
            return new Response(TOO_LARGE, { status: 413 });
        console.error("share: upload failed", error);
        return new Response("upload_failed", { status: 500 });
    } finally {
        await reservation.release();
        await driver.dispose();
    }
}
