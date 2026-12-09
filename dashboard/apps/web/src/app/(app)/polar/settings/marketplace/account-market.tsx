/**
 * The marketplace on a person's own Polar settings: their own models, and one
 * more scope for each organization where their role lets them offer models.
 */

import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";
import { offeredOrgs } from "@/lib/marketplace/picks";
import { MarketSection, type MarketScopeOption } from "@/components/polar/model-market";
import type { SessionUser } from "@/lib/session";

export async function AccountMarket({ user }: { user: SessionUser }) {
    const [t, orgs] = await Promise.all([getTranslations("modelMarket"), offeredOrgs(user).catch(() => [])]);
    const scopes: MarketScopeOption[] = [
        { id: "account", label: t("scope.account"), scope: { kind: "account" } },
        ...orgs.map((org: { id: string; name: string }) => ({ id: `org:${org.id}`, label: org.name, scope: { kind: "org" as const, orgId: org.id } }))
    ];
    return (
        <Messages namespaces={["modelMarket"]}>
            <MarketSection scopes={scopes} />
        </Messages>
    );
}
