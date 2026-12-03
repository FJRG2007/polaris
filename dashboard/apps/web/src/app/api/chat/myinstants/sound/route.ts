/**
 * One MyInstants sound's file, fetched by this server for the add-sound dialog
 * to preview and to cut (/api/chat/myinstants/sound?spaceId=&slug= or &link=),
 * or for the soundboard in a call to preview and to sound for the person who
 * pressed it (?meetingId=&slug=).
 *
 * The browser names a search result by its slug or hands over the link that
 * was pasted; the address actually fetched is rebuilt from either on this
 * side, only ever https on MyInstants' own host, through the guarded fetch.
 * Held to the chat permission and the door of the place it is asked from
 * (`requireMyInstantsScope`). The credit travels in two headers, so the dialog can keep it with the
 * sound it saves.
 */

import { backgroundUser, sessionCan } from "@/lib/session";
import { requireMyInstantsScope } from "@/lib/chat/myinstants-scope";
import { rateLimit } from "@/lib/rate-limit-service";
import { myInstantsPickSchema } from "@/lib/chat/myinstants";
import { myInstantsClip } from "@/lib/chat/myinstants-clips";
import { myInstants, MyInstantsError } from "@/lib/chat/myinstants-client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Files one account may fetch a minute: previews of a page of results. */
const SOUND_LIMIT = 40;
const SOUND_WINDOW_MS = 60_000;

const STATUS: Record<string, number> = {
    quota: 429,
    busy: 429,
    notFound: 404,
    tooLarge: 413,
    notAudio: 415,
    offline: 503,
    unavailable: 502
};

function failed(failure: string, status = STATUS[failure] ?? 502): Response {
    return Response.json({ failure }, { status, headers: { "cache-control": "no-store" } });
}

export async function GET(request: Request): Promise<Response> {
    const user = await backgroundUser();
    // i18n-ignore: status bodies no screen shows; the dialog says it in words
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
    // i18n-ignore: as above
    if (!(await sessionCan(user, "chat.use"))) return Response.json({ error: "Forbidden" }, { status: 403 });

    const query = new URL(request.url).searchParams;
    const parsed = myInstantsPickSchema.safeParse({
        spaceId: query.get("spaceId") ?? undefined,
        meetingId: query.get("meetingId") ?? undefined,
        slug: query.get("slug") ?? undefined,
        link: query.get("link") ?? undefined
    });
    if (!parsed.success) return failed("notFound", 400);
    try {
        await requireMyInstantsScope(user.id, parsed.data);
    } catch {
        // i18n-ignore: as above
        return Response.json({ error: "Forbidden" }, { status: 403 });
    }
    const throttle = await rateLimit(`myinstants-sound:${user.id}`, SOUND_LIMIT, SOUND_WINDOW_MS);
    if (!throttle.ok) return failed("busy");

    try {
        // A search result is read through the copy a call plays from, so the
        // presser's own copy and the room's are one fetch from MyInstants.
        const slug = parsed.data.slug;
        const sound = slug ? await myInstantsClip(slug.toLowerCase()) : await myInstants().sound(parsed.data);
        return new Response(sound.bytes as BodyInit, {
            headers: {
                "Content-Type": sound.mime,
                "Content-Length": String(sound.bytes.length),
                "Cache-Control": "private, no-store",
                "X-Content-Type-Options": "nosniff",
                "Content-Security-Policy": "default-src 'none'; sandbox",
                "X-Sound-Title": encodeURIComponent(sound.title),
                "X-Sound-Source": encodeURIComponent(sound.sourceUrl)
            }
        });
    } catch (caught) {
        return failed(caught instanceof MyInstantsError ? caught.reason : "unavailable");
    }
}
