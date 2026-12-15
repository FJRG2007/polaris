/**
 * Where gitlab.com delivers merge request events for the projects Polar
 * reviews. Authenticated by the secret each project's webhook was given
 * (X-Gitlab-Token), checked against its stored hash in `handleGitlabWebhook`;
 * a delivery that matches no project is answered the same as one that starts
 * nothing, so the route says nothing about which projects exist.
 *
 * GitLab must be able to reach this URL, so it only fires for instances with a
 * public address.
 */

import { handleGitlabWebhook } from "@/lib/code-review/gitlab-review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The largest delivery read. A merge request event is a few kilobytes. */
const BODY_MAX = 1024 * 1024;

export async function POST(request: Request): Promise<Response> {
    const secret = request.headers.get("x-gitlab-token") ?? "";
    if (!secret || secret.length > 256) return new Response(null, { status: 401 });
    if (request.headers.get("x-gitlab-event") !== "Merge Request Hook")
        return Response.json({ started: 0 });
    const text = await request.text();
    if (text.length > BODY_MAX) return new Response(null, { status: 413 });
    let payload: unknown;
    try {
        payload = JSON.parse(text);
    } catch {
        return new Response(null, { status: 400 });
    }
    const started = await handleGitlabWebhook({ secret, payload });
    return Response.json({ started: started.length });
}
