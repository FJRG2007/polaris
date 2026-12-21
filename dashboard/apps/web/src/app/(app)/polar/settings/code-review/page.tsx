/**
 * Polar > Settings > Code review. Moved here from Automations; the runs, orchestration and detailed
 * review settings stay where they were and are linked from here.
 */

import { Suspense } from "react";
import { redirect } from "next/navigation";
import { SetupNotice } from "@/app/(app)/automations/code-review/setup-notice";
import { Messages } from "@/components/i18n/messages";
import { providersFor } from "@/lib/agents/model-keys";
import { requireUser, sessionCan } from "@/lib/session";
import { readCodeReviewPreferences } from "@/lib/code-review/preferences";
import { FIRST_SETTINGS_SECTION, settingsSection } from "@/lib/polar/settings-path";
import { sectionMetadata } from "../section-page";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { getCapabilities } from "@polaris/config";
import { appBaseUrl } from "@/lib/domain-service";
import { isPublicUrl } from "@/lib/agents/agent-repo-service";
import { listUsageLimits } from "@/lib/agents/agent-usage-limits";
import {
    getPlatformAgentDefaults,
    listAgentDefaults,
    GENERAL_SCOPE
} from "@/lib/agents/agent-defaults-service";
import { UsageLimitsCard } from "@/app/(app)/admin/apps/[appId]/settings/_polar/usage-limits-card";
import { ReviewSetup } from "./review-setup";
import { HealthSection } from "./health-section";
import { listAgentRepos } from "@/lib/agents/agent-repo-service";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { securityStates } from "@/lib/code-review/security-analysis";
import { CodeReviewSettings } from "./code-review-settings";
import { repoPath } from "./[repoId]/sections";

export const dynamic = "force-dynamic";

export const generateMetadata = () => sectionMetadata("code-review");

export default async function Page({
    searchParams
}: {
    searchParams: Promise<{ repo?: string | string[] }>;
}) {
    const user = await requireUser();
    const [canRead, canManage] = await Promise.all([
        sessionCan(user, "agents.read"),
        sessionCan(user, "agents.manage")
    ]);
    if (!canRead) redirect(settingsSection(FIRST_SETTINGS_SECTION));
    const { repo: named } = await searchParams;
    const [preferences, providers, repos] = await Promise.all([
        readCodeReviewPreferences(user.id),
        providersFor(user.id),
        polarShelfOrg(user).then((org) => listAgentRepos(user.id, org))
    ]);
    const [tiers, platform, pools, base, limits] = await Promise.all([
        listAgentDefaults(user.id),
        getPlatformAgentDefaults(),
        prisma.runnerPool.findMany({
            where: { ownerId: user.id, enabled: true },
            select: { id: true, name: true },
            orderBy: { name: "asc" }
        }),
        appBaseUrl().catch(() => null),
        user.isAdmin && !user.viewingAs ? listUsageLimits() : Promise.resolve(null)
    ]);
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
    // The old dialog's address (`?repo=owner/name`) lands on that repository's page.
    const wanted = typeof named === "string" ? named.trim().toLowerCase() : "";
    const target = wanted ? repos.find((row) => row.repoFullName.toLowerCase() === wanted) : undefined;
    if (target) redirect(repoPath(target.id));
    const enabled = repos.filter((repo) => repo.enabled);
    const states = await securityStates(enabled.map((repo) => repo.id));
    return (
        // The defaults card is the repository bot's, in its words; the picker is Polar's and Deploy's.
        <Messages namespaces={["agents", "deployConfig", "admin", "polar", "components"]}>
            <CodeReviewSettings
                initialPreferences={preferences.own}
                canManage={canManage && !user.viewingAs}
                hasModel={providers.length > 0}
                securityRows={enabled.map((repo) => ({
                    id: repo.id,
                    name: repo.repoFullName,
                    choice: states[repo.id]?.choice ?? "off",
                    lastRunAt: states[repo.id]?.lastRunAt ?? null
                }))}
                setup={
                    canManage && !user.viewingAs ? (
                        <>
                            <ReviewSetup
                                tier={tier}
                                platform={platform}
                                pools={pools}
                                providers={providers}
                                notes={notes}
                            />
                            {limits ? <UsageLimitsCard limits={limits} /> : null}
                        </>
                    ) : null
                }
                healthNotice={
                    <Suspense fallback={null}>
                        <HealthSection />
                    </Suspense>
                }
                githubNotice={
                    // What GitHub still needs before a repository there can run,
                    // streamed in behind the page.
                    <Suspense fallback={null}>
                        <SetupNotice />
                    </Suspense>
                }
            />
        </Messages>
    );
}
