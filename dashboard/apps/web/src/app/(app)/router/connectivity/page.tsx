/**
 * Router > Connectivity (/router/connectivity): each router's internet lines, then
 * how often this deployment lost its connection or stopped being reachable from
 * outside, and for how long.
 *
 * Administrators - the same people the "cannot reach the internet" alert goes
 * to - and anybody one of them shared it with, who read it and nothing more
 * (`lib/connectivity/access`). The page awaits nothing but that check; the
 * record is read by the view after it has painted (`/api/watch/connectivity`),
 * so a navigation here never waits on the database.
 */

import { redirect } from "next/navigation";
import { homePathForUser, requireUser } from "@/lib/session";
import { connectivityReach } from "@/lib/connectivity/access";
import { Messages } from "@/components/i18n/messages";
import { ConnectivityView } from "./connectivity-view";
import { LineHistorySection } from "./line-history";

export const dynamic = "force-dynamic";

export default async function ConnectivityPage() {
    const user = await requireUser();
    const reach = await connectivityReach(user);
    if (!reach) redirect(`${await homePathForUser(user)}?denied=1`);
    return (
        <div className="flex min-w-0 flex-col gap-6">
            {/* The "tell me when it comes back" shortcut names its automation. */}
            <Messages namespaces={["watch", "automations"]}>
                {reach === "admin" ? <LineHistorySection /> : null}
                <ConnectivityView admin={reach === "admin"} />
            </Messages>
        </div>
    );
}
