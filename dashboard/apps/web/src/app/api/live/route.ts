/**
 * The live feeds of a tab over one connection - see `lib/live/feeds`.
 *
 * Each feed is answered by its own route's handler, with this request's cookies,
 * so who may follow what is decided exactly where it always was.
 */

import { z } from "zod";
import { backgroundUser } from "@/lib/session";
import { mergeFeeds } from "@/lib/live/merge-feeds";
import { GET as mail } from "@/app/api/mail/stream/route";
import { GET as chat } from "@/app/api/chat/stream/route";
import { GET as access } from "@/app/api/access/stream/route";
import { feedOf, FEED_PATHS, type FeedPath } from "@/lib/live/feeds";
import { GET as notifications } from "@/app/api/notifications/stream/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HANDLERS: Record<FeedPath, (request: Request) => Promise<Response>> = {
    "/api/access/stream": access,
    "/api/chat/stream": chat,
    "/api/mail/stream": mail,
    "/api/notifications/stream": notifications
};

/** One of each feed at most: a repeated one would open its work twice. */
const feedsSchema = z
    .array(z.string().max(512).refine((path) => feedOf(path) !== null))
    .min(1)
    .max(FEED_PATHS.length)
    .refine((paths) => new Set(paths.map(feedOf)).size === paths.length);

export async function GET(request: Request): Promise<Response> {
    // Nobody signed out is carried anything; what each feed allows is its own route's to say.
    if (!(await backgroundUser())) return Response.json({ error: "Unauthorized" }, { status: 401 });

    const asked = feedsSchema.safeParse(new URL(request.url).searchParams.getAll("feed"));
    if (!asked.success) return Response.json({ error: "Bad request" }, { status: 400 });

    const answers = await Promise.all(
        asked.data.map((path) =>
            HANDLERS[feedOf(path)!](
                new Request(new URL(path, request.url), { headers: request.headers, signal: request.signal })
            ).catch((caught: unknown) => {
                console.error("polaris: a live feed could not be opened:", caught);
                return new Response(null, { status: 503 });
            })
        )
    );
    // Nothing to carry: answered as the feed answered, so the browser stops asking.
    if (answers.every((answer) => !answer.ok)) return answers[0]!;

    return new Response(mergeFeeds(answers.map((answer) => (answer.ok ? answer.body : null))), {
        headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            "x-accel-buffering": "no"
        }
    });
}
