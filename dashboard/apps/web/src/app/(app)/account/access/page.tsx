/**
 * Access rules page (/account/access): the account's own rules - who may sign in
 * to it, from where and on what - and the saved address lists they are built out
 * of. The same lists are offered when scoping an API key, so an allowlist is
 * written once.
 */

import { cn, settingType } from "@polaris/ui";
import { accountRuleGroupIds } from "@polaris/core";
import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";
import { listAccessGroups, resolveEnforcedRules } from "@polaris/auth";
import { listAccountRules, reputationAvailable } from "@/lib/account-rules";
import { clientIp } from "@/lib/request-context";
import { requireUser } from "@/lib/session";
import { AccessView } from "./access-view";
import { SessionLimitsCard } from "@/components/session-limits-card";
import { accountSessionLimits, inheritedSessionLimits } from "@/lib/session-limits";
import { saveAccountSessionLimitsAction } from "./limit-actions";

export const dynamic = "force-dynamic";

export default async function AccessPage() {
    const user = await requireUser();
    const t = await getTranslations("account");
    const [rules, groups, ip, enforced, reputation, ownLimits, inheritedLimits] = await Promise.all(
        [
            listAccountRules(user.id),
            listAccessGroups(user.id),
            clientIp(),
            resolveEnforcedRules(user.id),
            reputationAvailable(),
            accountSessionLimits(user.id),
            inheritedSessionLimits("account", { userId: user.id, isAdmin: user.isAdmin })
        ]
    );

    return (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
            <div>
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                    {t("access.page.title")}
                </h1>
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t("access.page.intro")}
                </p>
            </div>
            {/* The rule list, its pages and the condition builder are the firewall's,
                and speak its words for what they share with it. */}
            <Messages namespaces={["firewall", "components"]}>
                <AccessView
                    groups={groups}
                    rules={rules}
                    signInGroupIds={accountRuleGroupIds(rules)}
                    reputation={reputation}
                    currentIp={ip ?? null}
                    enforced={enforced}
                />
            </Messages>
            {/* How many sessions and devices, and what a new device has to do:
                the account's own, inside what the instance and its
                organizations set. */}
            <SessionLimitsCard
                level="account"
                value={ownLimits}
                inherited={inheritedLimits}
                onSave={saveAccountSessionLimitsAction}
                stepUpPurpose="account-profile"
            />
        </div>
    );
}
