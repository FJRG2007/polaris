/**
 * The desktop app saying which song the Spotify app on this computer is playing,
 * or that none is.
 *
 * For somebody who never linked their Spotify account: the desktop app reads the
 * song from the computer itself, the way Discord does. A linked account outranks
 * it (see `reportLocalMusic`), so nobody shows the same song twice.
 *
 * Sent by the Polaris page inside the desktop app, on the session it is already
 * signed in with, when the song changes and once a minute while it plays. Rate
 * limited per account well above that.
 */

import * as core from "@polaris/core";
import { backgroundUser } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit-service";
import { readerWords } from "@/lib/i18n/reader-words";
import { reportLocalMusic } from "@/lib/presence-activity/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Reports one account may send in a window: far past anybody skipping songs. */
const REPORT_LIMIT = 20;
const REPORT_WINDOW_MS = 60_000;

export async function POST(request: Request): Promise<Response> {
    // Sent by the desktop app on its own while a song plays, not by anybody
    // using Polaris, so it must not keep the idle lock from closing.
    const user = await backgroundUser();
    if (!user) return Response.json({ error: (await readerWords("api"))("errors.signIn") }, { status: 401 });

    const throttle = await rateLimit(`activity-music:${user.id}`, REPORT_LIMIT, REPORT_WINDOW_MS);
    if (!throttle.ok) {
        return Response.json(
            { error: (await readerWords("api"))("errors.tooManyReports") },
            {
                status: 429,
                headers: { "Retry-After": String(Math.ceil(throttle.retryAfterMs / 1000)) }
            }
        );
    }

    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return Response.json({ error: (await readerWords("api"))("errors.unreadable") }, { status: 400 });
    }
    const report = core.musicReportSchema.safeParse(body);
    if (!report.success) return Response.json({ error: (await readerWords("api"))("errors.unreadable") }, { status: 400 });

    const outcome = await reportLocalMusic(user.id, report.data);
    return Response.json(outcome, { headers: { "Cache-Control": "private, no-store" } });
}
