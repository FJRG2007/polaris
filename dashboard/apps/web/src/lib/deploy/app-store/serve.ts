/** A stored file as an answer: whole or the slice a player asks for, and never
 *  something a browser would run as a page of Polaris. */

import type { FileRow } from "./files";
import { openFile } from "./files";
import { untrustedFileHeaders } from "@/lib/mime";
import { planRead, validatorsOf } from "@/lib/http-range";

export async function fileResponse(request: Request, row: FileRow, cache: string): Promise<Response> {
    const size = Number(row.size);
    const current = { ...validatorsOf(row.size, row.createdAt), etag: `"${row.id}"` };
    const headers: Record<string, string> = {
        ...untrustedFileHeaders(row.contentType),
        "content-type": row.contentType,
        "accept-ranges": "bytes",
        "cache-control": cache,
        etag: current.etag,
        "last-modified": current.lastModified
    };
    if (request.headers.get("if-none-match") === current.etag) return new Response(null, { status: 304, headers });
    const plan = planRead(request.headers.get("range"), request.headers.get("if-range"), size, current);
    if (plan.kind === "unsatisfiable")
        return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
    const range = plan.kind === "partial" ? plan.range : undefined;
    headers["content-length"] = String(range ? range.to - range.from + 1 : size);
    if (range) headers["content-range"] = `bytes ${range.from}-${range.to}/${size}`;
    const body = request.method === "HEAD" || size === 0 ? null : await openFile(row, range);
    return new Response(body, { status: range ? 206 : 200, headers });
}
