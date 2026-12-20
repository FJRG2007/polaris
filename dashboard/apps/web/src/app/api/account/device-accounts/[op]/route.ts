/**
 * The accounts signed in on this browser, as routes rather than server actions.
 *
 * The account switcher is in the shell of every page, so it is also in the
 * pages that were opened before an update. A server action is addressed by an
 * id only the build that served the page knows: after an update the list failed
 * to load, and pressing Retry asked for the same id again, forever. A route's
 * path is the same in every build. Each step runs the action it replaces, so
 * what may be done and the answer stay exactly what they were.
 *
 * No session is required, as for the actions: "switch back to my other account"
 * has to work from the screens the session guard sends people to.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { actionRoute } from "@/lib/poll-route";
import * as accounts from "@/app/device-account-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const none = z.object({});
const session = z.object({ sessionId: z.string().uuid() });
/** Without an id, the account the browser is acting as. */
const leaving = z.object({ sessionId: z.string().uuid().nullish() });
const open = { signedIn: false };

const STEPS: Record<string, (request: Request) => Promise<Response>> = {
    list: actionRoute(none, () => accounts.deviceAccountsAction(), open),
    switch: actionRoute(session, ({ sessionId }) => accounts.switchAccountAction(sessionId), open),
    "sign-out": actionRoute(
        leaving,
        ({ sessionId }) => accounts.signOutAccountAction(sessionId ?? null),
        open
    ),
    "sign-out-all": actionRoute(none, () => accounts.signOutAllAccountsAction(), open),
    "prepare-add": actionRoute(none, () => accounts.prepareAddAccountAction(), open)
};

export async function POST(
    request: Request,
    { params }: { params: Promise<{ op: string }> }
): Promise<Response> {
    const { op } = await params;
    const step = Object.hasOwn(STEPS, op) ? STEPS[op] : undefined;
    // i18n-ignore: a status body no screen shows
    if (!step) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return step(request);
}
