/**
 * GET /api/tv/state - what a connected TV shows: whose it is, and how much is
 * waiting for them. Counts only; a title on a shared screen is not this key's to read.
 *
 * Also how a TV learns it was asked to update (`updateRequest`), and where it says
 * what it runs: `?versionName=&versionCode=`, or failing those the version in its
 * user agent (`polaris-tv/<version>`). A malformed version is ignored, never refused.
 * Reporting `versionCode` is how a TV says it carries out `updateRequest`; one that
 * names only its version is never offered an update from /account/tv.
 *
 * `desired` is what the TV's owner asked of it from /account/tv
 * (`{ blocking, choice }`), or null when they never chose, so the TV keeps its
 * own setting. The TV acts once per `choice` and says what it did with
 * `?blocking=&blockingChoice=<choice>` (lib/tv/preferences); a malformed report
 * is ignored, never refused.
 *
 * `season` is this deployment's season calendar (`{ calendar }`, null inside when
 * the operator turned seasons off), so the TV dresses up on the same days.
 * `weather` is the weather outside the account's home, or null when no installed
 * app knows it. A TV older than either ignores it.
 *
 * `house` says whether Places has anything this account may see (`/api/tv/house`),
 * null when it could not be told in time.
 *
 * `?lan=` lists the addresses the TV has on its own network (lib/tv/lan-addresses),
 * so Places knows which television it is even when it calls from the router's address.
 *
 * `account` carries a `firstName` for the home greeting and the account's
 * `locale`, both null when there is none (lib/tv/account).
 */

import { prisma } from "@polaris/db";
import { tvCaller } from "@/lib/tv/auth";
import { tvAccount } from "@/lib/tv/account";
import { requestOrigin } from "@/lib/domain-service";
import { withKeyUsage } from "@/lib/api-usage/recorder";
import { actingUser } from "@/lib/mcp/acting-user";
import { appOutsideWeather } from "@/lib/app-extensions/registry";
import { seasonCalendar, seasonsAllowed } from "@/lib/seasonal-service";
import { tvHouse } from "@/lib/tv/house";
import * as updates from "@/lib/tv/update-requests";
import type { OutsideWeather } from "@/lib/app-extensions/types";
import * as preferences from "@/lib/tv/preferences";
import * as picks from "@/lib/tv/catalog-picks";
import { noteLanAddresses, readLanAddresses } from "@/lib/tv/lan-addresses";

/** What this TV says it runs, from the query or its user agent; null when neither reads. */
function reportedVersion(request: Request): updates.TvVersion | null {
    const query = new URL(request.url).searchParams;
    const versionCode = query.get("versionCode") ?? undefined;
    const candidates = [
        query.get("versionName"),
        updates.versionFromUserAgent(request.headers.get("user-agent"))
    ];
    for (const named of candidates) {
        if (!named) continue;
        const parsed = updates.tvVersionSchema.safeParse({ versionName: named, versionCode });
        if (parsed.success) return parsed.data;
        // A bad build number does not cost the version beside it.
        const nameOnly = updates.tvVersionSchema.safeParse({ versionName: named });
        if (nameOnly.success) return nameOnly.data;
    }
    return null;
}

/** The longest a poll waits for the weather; the TV asks again in minutes. */
const WEATHER_MS = 2_500;

/** Whether this TV has a house to show, so it offers the way in only then.
 *  Null when it could not be told in time: the TV keeps what it knew. */
async function houseFor(tv: { userId: string; keyId: string }): Promise<boolean | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const late = new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), WEATHER_MS);
        });
        const asked = tvHouse(tv, true).then((house) => house !== null);
        return await Promise.race([asked, late]);
    } catch (caught) {
        console.error("polaris: a TV was answered without the house:", caught);
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/** The weather outside, never at the cost of the rest of the answer. */
async function weatherFor(userId: string): Promise<OutsideWeather | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const late = new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), WEATHER_MS);
        });
        const asked = actingUser(userId).then((user) => (user ? appOutsideWeather(user) : null));
        return await Promise.race([asked, late]);
    } catch (caught) {
        console.error("polaris: a TV was answered without the weather:", caught);
        return null;
    } finally {
        clearTimeout(timer);
    }
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withKeyUsage(async (request: Request): Promise<Response> => {
    const caller = await tvCaller(request);
    if (caller instanceof Response) return caller;
    const version = reportedVersion(request);
    if (version) await updates.noteTvVersion(caller.keyId, version);
    const blocking = preferences.reportedBlocking(request);
    if (blocking) await preferences.noteTvBlocking(caller.keyId, caller.userId, blocking);
    const catalog = picks.reportedCatalog(request);
    if (catalog) await picks.noteTvCatalog(caller.keyId, caller.userId, catalog);
    noteLanAddresses(caller.keyId, readLanAddresses(new URL(request.url).searchParams.get("lan")));
    const unreadWhere = { userId: caller.userId, readAt: null };
    const [user, unread, alerts, updateRequest, desired, weather, calendar, house] =
        await Promise.all([
        prisma.user.findUnique({
            where: { id: caller.userId },
            select: { name: true, firstName: true, locale: true }
        }),
        prisma.notification.count({ where: unreadWhere }),
        prisma.notification.count({
            where: { ...unreadWhere, OR: [{ actionRequired: true }, { level: "danger" }] }
        }),
        updates.pendingTvUpdate(caller.keyId),
        preferences.desiredFor(caller.keyId),
        weatherFor(caller.userId),
        seasonsAllowed().then((allowed) => (allowed ? seasonCalendar() : null)),
        houseFor(caller)
    ]);
    if (!user) return new Response(null, { status: 401 });
    return Response.json(
        {
            instance: { name: new URL(requestOrigin(request)).host },
            account: tvAccount(user),
            unread,
            alerts,
            updateRequest,
            desired,
            weather,
            season: { calendar },
            house
        },
        { headers: { "cache-control": "no-store" } }
    );
});
