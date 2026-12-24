/**
 * GET /api/tv/inbox - what somebody just sent this TV to show. Held open for up
 * to 25 seconds, so a send reaches a TV sitting on Home at once without it
 * polling hard. Answers `{ show: null }` when nothing came.
 *
 * `show.path` is the page to open, carrying a ticket for that one show in its
 * fragment. POST ends a show from the TV: Back was pressed, or it would not open.
 */

import { smallJson } from "@/lib/tv/show/small-json";
import { z } from "zod";
import { prisma } from "@polaris/db";
import { tvCaller } from "@/lib/tv/auth";
import { tvAccount } from "@/lib/tv/account";
import { withKeyUsage } from "@/lib/api-usage/recorder";
import { openPath, tvShows } from "@/lib/tv/show/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WAIT_MAX_S = 25;

const querySchema = z.object({
    wait: z.coerce.number().int().min(0).max(WAIT_MAX_S).default(WAIT_MAX_S)
});
const closeSchema = z.object({ id: z.string().uuid(), failed: z.boolean().default(false) });

const answer = (body: unknown): Response =>
    Response.json(body, { headers: { "cache-control": "no-store" } });

export const GET = withKeyUsage(async (request: Request): Promise<Response> => {
    const caller = await tvCaller(request, "-inbox");
    if (caller instanceof Response) return caller;
    const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) return new Response(null, { status: 400 });
    let show = tvShows.offer(caller.keyId);
    if (!show && query.data.wait > 0) {
        await tvShows.wait(caller.keyId, query.data.wait * 1000, request.signal);
        show = request.signal.aborted ? null : tvShows.offer(caller.keyId);
    }
    if (!show || show.userId !== caller.userId) return answer({ show: null });
    const user = await prisma.user.findUnique({
        where: { id: caller.userId },
        select: { name: true, firstName: true, locale: true }
    });
    const locale = (user && tvAccount(user).locale) || "en-US";
    return answer({ show: { id: show.id, path: openPath(show, locale) } });
});

export const POST = withKeyUsage(async (request: Request): Promise<Response> => {
    const caller = await tvCaller(request);
    if (caller instanceof Response) return caller;
    const body = closeSchema.safeParse(await smallJson(request));
    if (!body.success) return new Response(null, { status: 400 });
    tvShows.close(body.data.id, caller.keyId, body.data.failed);
    return answer({});
});
