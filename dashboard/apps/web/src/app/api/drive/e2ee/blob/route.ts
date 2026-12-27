/**
 * Sealed blobs of the signed-in account's encrypted Drive. `PUT ?id=&size=`
 * writes one blob the browser sealed (never over another, never more bytes
 * than declared); `PUT ?id=&size=&block=n` writes one 4 MiB block of it, so a
 * large upload goes in parallel and resumes per block; `GET ?upload=&size=`
 * answers the blocks already in, and `DELETE ?upload=` drops a stopped
 * upload's blocks. `GET ?node=` reads a file node's blob, honoring Range so a
 * seek fetches only the chunks it opens. The bytes are ciphertext either way:
 * the server never holds a key that opens them. 404 while not served here.
 */

import { z } from "zod";
import { apiUser } from "@/lib/api-session";
import { sessionCan } from "@/lib/session";
import { pipeThenDispose } from "@/lib/drive-stream";
import * as nodes from "@/lib/drive/e2ee/nodes";
import { lowerUuid, SEALED_MAX_BYTES } from "@/lib/drive/e2ee/schemas";
import { driveE2eeServed } from "@/lib/drive/e2ee/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RANGE = /^bytes=(\d+)-(\d*)$/;
const NO_STORE = { "cache-control": "no-store" } as const;

const sealedSize = z.coerce.number().int().min(49).max(SEALED_MAX_BYTES);
const putQuery = z.object({
    id: lowerUuid,
    size: sealedSize,
    block: z.coerce.number().int().min(0).optional()
});
const getQuery = z.object({ node: lowerUuid });
const uploadQuery = z.object({ upload: lowerUuid, size: sealedSize });
const dropQuery = z.object({ upload: lowerUuid });

/** The query's values, with a parameter that is absent left out rather than sent as null. */
function queryOf(request: Request, names: ReadonlyArray<string>): Record<string, string> {
    const params = new URL(request.url).searchParams;
    return Object.fromEntries(
        names.flatMap((name) => (params.has(name) ? [[name, params.get(name)!]] : []))
    );
}

function answer(body: string, status: number): Response {
    return new Response(body, { status, headers: NO_STORE });
}

export async function PUT(request: Request): Promise<Response> {
    if ((await driveE2eeServed()) === "off") return answer("Not found", 404);
    const user = await apiUser();
    if (user instanceof Response) return user;
    if (user.viewingAs || !(await sessionCan(user, "drive.write"))) return answer("Forbidden", 403);
    const query = putQuery.safeParse(queryOf(request, ["id", "size", "block"]));
    if (!query.success || !request.body) return answer("Invalid", 400);
    const refusal = await nodes.writeRefusal(user.id, true);
    if (refusal) return answer(refusal, 409);
    const { id, size, block } = query.data;
    try {
        const result =
            block === undefined
                ? await nodes.writeBlob(user.id, id, size, request.body)
                : await nodes.writeBlock(user.id, id, size, block, request.body);
        if (result === "written") return answer("", 201);
        if (result === "invalid") return answer("Invalid", 400);
        if (result === "fileTooLarge" || result === "storageFull")
            return Response.json({ error: result }, { status: 413, headers: NO_STORE });
        // A block retried after its answer was lost is already in: done, not a clash.
        if (result === "exists" && block !== undefined) return answer("", 200);
        return answer(result, result === "too-big" ? 413 : result === "short" ? 400 : 409);
    } catch (error) {
        console.error("drive e2ee: blob write failed:", error);
        return answer("failed", 500);
    }
}

export async function GET(request: Request): Promise<Response> {
    if ((await driveE2eeServed()) === "off") return answer("Not found", 404);
    const user = await apiUser();
    if (user instanceof Response) return user;
    if (user.viewingAs || !(await sessionCan(user, "drive.read"))) return answer("Forbidden", 403);
    if (new URL(request.url).searchParams.has("upload")) {
        const upload = uploadQuery.safeParse(queryOf(request, ["upload", "size"]));
        if (!upload.success) return answer("Invalid", 400);
        const present = await nodes.blocksPresent(user.id, upload.data.upload, upload.data.size);
        return Response.json({ present }, { headers: NO_STORE });
    }
    const query = getQuery.safeParse({ node: new URL(request.url).searchParams.get("node") });
    if (!query.success) return answer("Invalid", 400);
    const match = RANGE.exec(request.headers.get("range") ?? "");
    const range = match
        ? { start: Number(match[1]), end: match[2] ? Number(match[2]) : Number.MAX_SAFE_INTEGER }
        : null;
    let opened;
    try {
        opened = await nodes.openBlob(user.id, query.data.node, range);
    } catch (error) {
        if (error instanceof RangeError) return answer("Range not satisfiable", 416);
        console.error("drive e2ee: blob read failed:", error);
        return answer("failed", 500);
    }
    if (!opened) return answer("Not found", 404);
    const headers = new Headers({
        ...NO_STORE,
        "content-type": "application/octet-stream",
        "accept-ranges": "bytes",
        "content-length": String(opened.end - opened.start + 1),
        "x-content-type-options": "nosniff"
    });
    const partial = opened.ranged;
    if (partial) headers.set("content-range", `bytes ${opened.start}-${opened.end}/${opened.size}`);
    return new Response(pipeThenDispose(opened.stream, opened.driver), {
        status: partial ? 206 : 200,
        headers
    });
}

export async function DELETE(request: Request): Promise<Response> {
    if ((await driveE2eeServed()) === "off") return answer("Not found", 404);
    const user = await apiUser();
    if (user instanceof Response) return user;
    if (user.viewingAs || !(await sessionCan(user, "drive.write"))) return answer("Forbidden", 403);
    const query = dropQuery.safeParse(queryOf(request, ["upload"]));
    if (!query.success) return answer("Invalid", 400);
    await nodes.dropParts(user.id, query.data.upload);
    return new Response(null, { status: 204, headers: NO_STORE });
}
