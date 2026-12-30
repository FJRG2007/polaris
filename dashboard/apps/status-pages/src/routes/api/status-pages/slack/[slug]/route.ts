/**
 * Where a page's Slack app sends `/subscribe`. The request's signature, made
 * with the app's signing secret, is the credential.
 */

import { slackCommand } from "../../../../../lib/slack";

export async function POST(
    request: Request,
    context: { params: Promise<unknown> }
): Promise<Response> {
    const { slug } = (await context.params) as { slug?: string };
    if (!slug || !/^[a-z0-9-]{1,60}$/.test(slug)) return new Response(null, { status: 404 });
    return slackCommand(slug, request);
}
