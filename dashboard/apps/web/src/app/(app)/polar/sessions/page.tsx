import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { polarAccessFor } from "@/lib/polar/access";
import { getTranslations } from "@/lib/i18n/request";
import { homePathForUser, requireUser, userHasManage } from "@/lib/session";
import { SessionsScreen } from "@/components/polar/session-lifecycle/sessions-screen";
import { EmptyState } from "@polaris/ui";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("polar");
    return { title: t("sessionLifecycle.sessions.title") };
}

/** Polar Code's sessions as a list the person filters by tag and status, with
 *  the Archive beside it. The rows are read by the screen itself. */
export default async function PolarSessionsPage({
    searchParams
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const user = await requireUser();
    if (!(await polarAccessFor(user.id)).use) redirect(await homePathForUser(user));
    const [canRead, canManage, t, query] = await Promise.all([
        userHasManage(user, "agents.read"),
        userHasManage(user, "agents.manage"),
        getTranslations("polar"),
        searchParams
    ]);
    if (!canRead) return <EmptyState title={t("sessionLifecycle.errors.noAccess")} />;
    return <SessionsScreen canManage={canManage} initialView={query.view === "archived" ? "archived" : "active"} />;
}
