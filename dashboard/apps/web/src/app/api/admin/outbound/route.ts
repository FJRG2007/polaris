/**
 * The names outside this network the dashboard connects to, a page at a time.
 * Admin-only. Node runtime for Prisma.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { apiAdmin } from "@/lib/api-session";
import { outboundHosts } from "@/lib/outbound/service";
import { readerWords } from "@/lib/i18n/reader-words";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
    query: z.string().trim().toLowerCase().max(253).default(""),
    cursor: z.string().min(1).max(253).nullable().default(null),
    blocked: z.enum(["0", "1"]).default("0")
});

export async function GET(request: Request): Promise<Response> {
    const user = await apiAdmin();
    if (user instanceof Response) return user;
    const failed = async (status: number) =>
        NextResponse.json({ error: (await readerWords("admin"))("outbound.loadFailed") }, { status });
    const parsed = querySchema.safeParse(
        Object.fromEntries(new URL(request.url).searchParams.entries())
    );
    if (!parsed.success) return failed(400);
    try {
        const { query, cursor, blocked } = parsed.data;
        return NextResponse.json(await outboundHosts({ query, cursor, blocked: blocked === "1" }), {
            headers: { "cache-control": "private, no-store" }
        });
    } catch (caught) {
        console.error("polaris: the outbound connections could not be read:", caught);
        return failed(500);
    }
}
