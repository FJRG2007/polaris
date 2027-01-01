/**
 * The marketplace on a person's own Polar settings: their own models, and one
 * more scope for each organization where their role lets them offer models.
 * The organizations are not listed here - there can be thousands - only
 * whether there are any; the picker reads them a page at a time.
 */

import { Messages } from "@/components/i18n/messages";
import { offersOrgs } from "@/lib/marketplace/picks";
import { MarketSection } from "@/components/polar/model-market";
import type { SessionUser } from "@/lib/session";

export async function AccountMarket({ user }: { user: SessionUser }) {
    const orgs = await offersOrgs(user).catch(() => false);
    return (
        <Messages namespaces={["modelMarket"]}>
            <MarketSection
                scopes={orgs ? "account-and-orgs" : "account"}
                viewerId={user.id}
            />
        </Messages>
    );
}
