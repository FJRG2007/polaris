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
import { HealthSection } from "./health-section";
import { listAgentRepos } from "@/lib/agents/agent-repo-service";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { securityStates } from "@/lib/code-review/security-analysis";
import { CodeReviewSettings } from "./code-review-settings";

export const dynamic = "force-dynamic";

export const generateMetadata = () => sectionMetadata("code-review");

export default async function Page() {
    const user = await requireUser();
    const [canRead, canManage] = await Promise.all([
        sessionCan(user, "agents.read"),
        sessionCan(user, "agents.manage")
    ]);
    if (!canRead) redirect(settingsSection(FIRST_SETTINGS_SECTION));
    const [preferences, providers, repos] = await Promise.all([
        readCodeReviewPreferences(user.id),
        providersFor(user.id),
        polarShelfOrg(user).then((org) => listAgentRepos(user.id, org))
    ]);
    const enabled = repos.filter((repo) => repo.enabled);
    const states = await securityStates(enabled.map((repo) => repo.id));
    return (
        // The repository settings dialog is the repository bot's, in its words.
        <Messages namespaces={["agents", "deployConfig"]}>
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
