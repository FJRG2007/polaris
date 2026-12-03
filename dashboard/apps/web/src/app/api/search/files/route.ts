/**
 * Drive files for the palette's Files command, a page at a time. The walk, its
 * budget and its refusals are `file-search`; this is the request around it.
 */

import { z } from "zod";
import { SEARCH_TERM_MAX } from "@polaris/core";
import { apiUser } from "@/lib/api-session";
import { searchFiles } from "@/lib/search/file-search";
import { readerWords } from "@/lib/i18n/reader-words";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
    query: z.string().trim().max(SEARCH_TERM_MAX).default(""),
    cursor: z.coerce.number().int().min(0).max(10_000).default(0)
});

export async function GET(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const params = new URL(request.url).searchParams;
    const parsed = querySchema.safeParse({
        query: params.get("q") ?? "",
        cursor: params.get("cursor") ?? undefined
    });
    if (!parsed.success) {
        return Response.json({ error: (await readerWords("api"))("errors.searchFailed") }, { status: 400 });
    }
    try {
        const page = await searchFiles(user, parsed.data.query, parsed.data.cursor);
        return Response.json(page, { headers: { "cache-control": "no-store" } });
    } catch (caught) {
        console.error(caught);
        return Response.json({ error: (await readerWords("api"))("errors.searchFailed") }, { status: 500 });
    }
}
