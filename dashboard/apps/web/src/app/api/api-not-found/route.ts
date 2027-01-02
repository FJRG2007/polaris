/**
 * What the API hostname answers for an address nothing else does: a 404 in JSON
 * rather than the dashboard's error page. Reached only by the fallback rewrite in
 * `next.config.mjs`.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function notFound(): Response {
    return Response.json({ error: "Not found" }, { status: 404 });
}

export { notFound as GET, notFound as POST, notFound as PUT, notFound as PATCH, notFound as DELETE };
