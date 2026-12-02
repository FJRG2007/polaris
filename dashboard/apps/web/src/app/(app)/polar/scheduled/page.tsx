import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { polarAccessFor } from "@/lib/polar/access";
import { getTranslations } from "@/lib/i18n/request";
import { homePathForUser, requireUser, userHasManage } from "@/lib/session";
import { ScheduledScreen } from "@/components/polar/session-lifecycle/scheduled-screen";
import { EmptyState } from "@polaris/ui";
import { Messages } from "@/components/i18n/messages";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("polar");
    return { title: t("sessionLifecycle.scheduled.title") };
}

/** "My scheduled tasks": every prompt the person set to run on its own, in
 *  every repository and session. Starting sessions needs `agents.manage`. */
export default async function PolarScheduledPage() {
    const user = await requireUser();
    if (!(await polarAccessFor(user.id)).use) redirect(await homePathForUser(user));
    const [canManage, t] = await Promise.all([userHasManage(user, "agents.manage"), getTranslations("polar")]);
    if (!canManage) return <EmptyState title={t("sessionLifecycle.errors.noAccess")} />;
    // The cron field is the one Deploy's schedules use, with its own words.
    return (
        <Messages namespaces={["deployConfig"]}>
            <ScheduledScreen />
        </Messages>
    );
}
