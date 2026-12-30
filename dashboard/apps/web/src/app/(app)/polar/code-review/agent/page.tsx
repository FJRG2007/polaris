/** The reviewer: when it runs, on which model, and how it reviews. Rules and
 *  what it has learned belong to each repository and are linked from here. */

import Link from "next/link";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { codeReviewPagePath } from "../pages";
import { settingType } from "@polaris/ui";
import { requireCodeReviewAccess } from "../access";
import { ReviewSetup } from "../review-setup";
import { getCapabilities } from "@polaris/config";
import { appBaseUrl } from "@/lib/domain-service";
import { PreferencesCard } from "../preferences-card";
import { keySourcesFor } from "@/lib/agents/model-keys";
import { firstModelOf } from "@/lib/agents/model-default";
import { modelProviders } from "@/lib/agents/agent-providers";
import { ModelSummary } from "@/components/agent-defaults-card";
import { getTranslations } from "@/lib/i18n/request";
import { isPublicUrl } from "@/lib/agents/agent-repo-service";
import { readCodeReviewPreferences } from "@/lib/code-review/preferences";
import {
    GENERAL_SCOPE,
    getPlatformAgentDefaults,
    listAgentDefaults
} from "@/lib/agents/agent-defaults-service";

export const dynamic = "force-dynamic";

/** The `provider/` a provider's model slugs start with. */
function prefixOf(provider: string): string {
    return modelProviders().find((entry) => entry.slug === provider)?.modelPrefix ?? provider;
}

export default async function Page() {
    const [{ user, canManage }, t] = await Promise.all([
        requireCodeReviewAccess(),
        getTranslations("polar")
    ]);
    const [preferences, sources, tiers, platform, pools, base] = await Promise.all([
        readCodeReviewPreferences(user.id),
        keySourcesFor(user.id),
        listAgentDefaults(user.id),
        getPlatformAgentDefaults(),
        prisma.runnerPool.findMany({
            where: { ownerId: user.id, enabled: true },
            select: { id: true, name: true },
            orderBy: { name: "asc" }
        }),
        appBaseUrl().catch(() => null)
    ]);
    const providers = [...sources.keys()];
    const keys = Object.fromEntries(
        [...sources].map(([provider, source]) => [prefixOf(provider), source])
    );
    const tier = tiers.find((row) => row.scope === GENERAL_SCOPE) ?? null;
    const notes = (["private", "public"] as const).map((visibility) => ({
        visibility,
        advice: core.recommendExecution({
            isPrivate: visibility === "private",
            servingPool: pools.length > 0,
            serverCapable: getCapabilities().docker,
            publiclyReachable: isPublicUrl(base)
        })
    }));
    return (
        <div className="flex min-w-0 flex-col gap-4">
            {!canManage ? <p className={settingType.hint}>{t("codeReview.readOnly")}</p> : null}
            {canManage ? (
                <ReviewSetup
                    tier={tier}
                    platform={platform}
                    pools={pools}
                    providers={providers}
                    notes={notes}
                    fallbackModel={firstModelOf(providers)}
                    keys={keys}
                />
            ) : (
                <ModelSummary
                    model={tier?.model ?? platform.model ?? (firstModelOf(providers) || null)}
                    from={t("codeReview.agent.model")}
                    keys={keys}
                />
            )}
            <PreferencesCard initial={preferences.own} canManage={canManage} />
            <p className={settingType.hint}>
                {t.rich("codeReview.agent.perRepo", {
                    link: (chunks) => (
                        <Link
                            href={codeReviewPagePath("repositories")}
                            className="text-primary underline"
                        >
                            {chunks}
                        </Link>
                    )
                })}
            </p>
        </div>
    );
}
