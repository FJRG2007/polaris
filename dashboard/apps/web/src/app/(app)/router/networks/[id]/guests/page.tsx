/**
 * The guest portal of one network (/router/networks/<id>/guests?router=<id>):
 * its access codes, who is online, the people invited and the guests who
 * registered. A page of its own, so it can be linked to and come back to.
 */

import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/session";
import { refSchema } from "@/lib/router/portal/schema";
import { GuestsView, type GuestTab } from "./guests-view";
import { portalTarget } from "@/lib/router/portal/service";
import { inviteNetwork } from "@/lib/router/portal/invite-network";

export const dynamic = "force-dynamic";

const TABS: readonly GuestTab[] = ["vouchers", "sessions", "guests"];

export default async function GuestPortalPage({
    params,
    searchParams
}: {
    params: Promise<{ id: string }>;
    searchParams: Promise<{ router?: string; tab?: string }>;
}) {
    await requireAdmin();
    const [{ id }, query] = await Promise.all([params, searchParams]);
    const ref = refSchema.safeParse({ r: query.router, n: id });
    if (!ref.success) notFound();
    const [target, invite] = await Promise.all([
        portalTarget(ref.data.r, ref.data.n),
        inviteNetwork(ref.data.r, ref.data.n)
    ]);
    return (
        <GuestsView
            routerId={ref.data.r}
            networkId={ref.data.n}
            networkName={target?.network.name ?? null}
            mode={target?.config.mode ?? null}
            // Only why not: the Wi-Fi password never reaches the page's props.
            blocked={invite.blocked}
            firstTab={TABS.find((one) => one === query.tab)}
        />
    );
}
