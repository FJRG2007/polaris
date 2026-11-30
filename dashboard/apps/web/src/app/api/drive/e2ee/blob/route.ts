/**
 * Sealed blobs of the signed-in account's encrypted Drive. `PUT ?id=&size=`
 * writes one blob the browser sealed (never over another, never more bytes
 * than declared); `GET ?node=` reads a file node's blob, honoring Range so a
 * seek fetches only the chunks it opens. The bytes are ciphertext either way:
 * the server never holds a key that opens them. 404 while not served here.
 */

import { z } from "zod";
import { apiUser } from "@/lib/api-session";
import { sessionCan } from "@/lib/session";
import { pipeThenDispose } from "@/lib/drive-stream";
import * as nodes from "@/lib/drive/e2ee/nodes";
import { SEALED_MAX_BYTES } from "@/lib/drive/e2ee/schemas";
import { driveE2eeServed } from "@/lib/drive/e2ee/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RANGE = /^bytes=(\d+)-(\d*)$/;
const NO_STORE = { "cache-control": "no-store" } as const;

const putQuery = z.object({ id: z.string().uuid(), size: z.coerce.number().int().min(49).max(SEALED_MAX_BYTES) });
const getQuery = z.object({ node: z.string().uuid() });

function answer(body: string, status: number): Response {
    return new Response(body, { status, headers: NO_STORE });
}

export async function PUT(request: Request): Promise<Response> {
    if ((await driveE2eeServed()) === "off") return answer("Not found", 404);
    const user = await apiUser();
    if (user instanceof Response) return user;
    if (user.viewingAs || !(await sessionCan(user, "drive.write"))) return answer("Forbidden", 403);
    const url = new URL(request.url);
    const query = putQuery.safeParse({ id: url.searchParams.get("id"), size: url.searchParams.get("size") });
    if (!query.success || !request.body) return answer("Invalid", 400);
    const refusal = await nodes.writeRefusal(user.id, true);
    if (refusal) return answer(refusal, 409);
    try {
        const result = await nodes.writeBlob(user.id, query.data.id, query.data.size, request.body);
        if (result === "written") return answer("", 201);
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
    if (!(await sessionCan(user, "drive.read"))) return answer("Forbidden", 403);
    const query = getQuery.safeParse({ node: new URL(request.url).searchParams.get("node") });
    if (!query.success) return answer("Invalid", 400);
    const match = RANGE.exec(request.headers.get("range") ?? "");
    const range = match ? { start: Number(match[1]), end: match[2] ? Number(match[2]) : Number.MAX_SAFE_INTEGER } : null;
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
    return new Response(pipeThenDispose(opened.stream, opened.driver), { status: partial ? 206 : 200, headers });
}
