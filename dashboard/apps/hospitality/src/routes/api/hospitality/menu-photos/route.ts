/**
 * Photos of a printed menu, read into text for the catalog import. GET says
 * whether the reader can read photos at all (it needs Polar's vision model);
 * POST takes one photo and answers with the text read from it. The screen
 * reads the photos one after another and turns the joined text into rows, so
 * nothing here stores anything.
 */

import { host } from "@polaris/app-host";
import { own } from "../../../../lib/own-permission";

/** The reader refuses anything larger; checking here saves the upload. */
const MAX_BYTES = 10 * 1024 * 1024;

/** The reader's refusal codes and the status each one answers with. */
const STATUS: Record<string, number> = {
    "not-configured": 503,
    unsupported: 415,
    "too-large": 413,
    unreadable: 422,
    limit: 429,
    "rate-limited": 429,
    "provider-auth": 502,
    "provider-error": 502
};

/** One read at a time per person: a model read is slow and costs the venue. */
const reading = new Set<string>();

async function manager(): Promise<string | null> {
    try {
        const user = await host.session.requirePermission(own("hospitality.menu.write"));
        return user.id;
    } catch {
        return null;
    }
}

export async function GET(): Promise<Response> {
    const userId = await manager();
    if (!userId) return Response.json({ error: "forbidden" }, { status: 403 });
    const status = await host.documents.documentReaderStatus(userId);
    return Response.json({ images: status.images });
}

export async function POST(request: Request): Promise<Response> {
    const userId = await manager();
    if (!userId) return Response.json({ error: "forbidden" }, { status: 403 });
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > MAX_BYTES) return Response.json({ error: "too-large" }, { status: 413 });
    if (reading.has(userId)) return Response.json({ error: "busy" }, { status: 429 });
    reading.add(userId);
    try {
        const bytes = new Uint8Array(await request.arrayBuffer());
        const read = await host.documents.readDocument(userId, { bytes });
        return Response.json({ text: read.text });
    } catch (caught) {
        if (caught instanceof Error && caught.name === "DocumentReadRefusal") {
            const code = (caught as Error & { code?: string }).code ?? "";
            const known = code in STATUS ? code : "provider-error";
            return Response.json({ error: known }, { status: STATUS[known] });
        }
        console.error("hospitality: a menu photo could not be read:", caught);
        return Response.json({ error: "provider-error" }, { status: 502 });
    } finally {
        reading.delete(userId);
    }
}
