/**
 * The images a code review carries.
 *
 * Public: GitHub fetches them through its image proxy, which holds no session
 * and no key. Nothing here is about the instance or a repository - the name
 * picks one of a fixed set of drawings.
 */

import { renderReviewBadge } from "@/lib/agents/review-badges";

export async function GET(
    request: Request,
    { params }: { params: Promise<{ badge: string }> }
): Promise<Response> {
    const { badge } = await params;
    const theme = new URL(request.url).searchParams.get("theme") === "dark" ? "dark" : "light";
    const svg = badge.endsWith(".svg") ? renderReviewBadge(badge.slice(0, -4), theme) : null;
    if (!svg) return new Response("Not found", { status: 404 });
    return new Response(svg, {
        headers: {
            "Content-Type": "image/svg+xml; charset=utf-8",
            "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"
        }
    });
}
