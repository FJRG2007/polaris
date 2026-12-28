/**
 * GET /api/deck/choices?action=&field=&q= - one field's choices narrowed by a
 * search, for a picker over more than the catalog carries. Checked as the
 * catalog is: the key's scopes, and what its owner can see.
 */

import { z } from "zod";
import { deckChoices } from "@/lib/deck/deck-service";
import { deckCaller, deckWords } from "@/lib/deck/auth";
import { withKeyUsage } from "@/lib/api-usage/recorder";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const askSchema = z.object({
    action: z.string().trim().min(1).max(80),
    field: z.string().trim().min(1).max(40),
    query: z.string().trim().max(100)
});

export const GET = withKeyUsage(async (request: Request): Promise<Response> => {
    const caller = await deckCaller(request, "call");
    if (caller instanceof Response) return caller;
    const search = new URL(request.url).searchParams;
    const ask = askSchema.safeParse({
        action: search.get("action") ?? "",
        field: search.get("field") ?? "",
        query: search.get("q") ?? ""
    });
    if (!ask.success) return Response.json({ error: "Bad request" }, { status: 400 });
    const choices = await deckChoices(caller, deckWords(caller), ask.data);
    if (!choices) return Response.json({ error: "Not found" }, { status: 404 });
    return Response.json({ choices }, { headers: { "cache-control": "no-store" } });
});
