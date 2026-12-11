/**
 * Another account for an app that refused this one (/oauth/switch).
 *
 * Reached from the block page `/edge/authorize` serves to a signed-in account the
 * app's rule does not admit. It lives on the dashboard's host, the one that holds
 * this browser's sessions: the accounts are listed and switched here, and the app's
 * host only ever sees the token `/edge/authorize` mints for whichever account ends up
 * active. Choosing one sends the browser back through that hop, so the rule is
 * decided again for the new account - and an account that is refused too lands on
 * the same block page, with the same way here, rather than going round in a loop.
 *
 * Nothing here is on the path of a visitor who is let in: the page is only ever
 * reached by pressing the button on a refusal.
 */

import { auth } from "@/lib/auth";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { SwitchView } from "./switch-view";
import { resolveSession } from "@/lib/session";
import { MAX_DEVICE_ACCOUNTS, deviceAccountRoom, listDeviceAccounts } from "@polaris/auth";
import { edgeAddAccountPath, edgeAuthorizePath, routedEdgeTarget } from "@/lib/edge-switch";

export const dynamic = "force-dynamic";

export default async function SwitchAccountPage({
    searchParams
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const params = await searchParams;
    // Only an address one of this instance's apps answers on: anything else is not a
    // place this page sends anybody, signed in or not.
    const routed = await routedEdgeTarget(params.redirect);
    if (!routed) redirect("/");
    const target = routed.url.href;
    const session = await resolveSession().catch(() => null);
    // Signed out since the block page: the ordinary sign-in, back to the same app.
    if (!session) redirect(`/oauth/login?redirect=${encodeURIComponent(edgeAuthorizePath(target))}`);
    const accounts = await listDeviceAccounts(auth, new Headers(await headers())).catch(() => []);
    const others = accounts.filter((account) => !account.active);
    // Nothing to switch to: the only thing left to do is sign in to another one.
    if (others.length === 0) redirect(edgeAddAccountPath(target));
    return (
        <SwitchView
            name={session.name}
            host={routed.url.host}
            accounts={others.map((account) => ({
                id: account.sessionId,
                userId: account.userId,
                name: account.name,
                email: account.email
            }))}
            authorize={edgeAuthorizePath(target)}
            add={deviceAccountRoom(accounts.length) > 0 ? edgeAddAccountPath(target) : null}
            max={MAX_DEVICE_ACCOUNTS}
        />
    );
}
