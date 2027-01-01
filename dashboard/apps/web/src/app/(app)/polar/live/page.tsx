import type { Metadata } from "next";
import { PAGE_FILL, cn } from "@polaris/ui";
import { redirect } from "next/navigation";
import { polarAccessFor } from "@/lib/polar/access";
import { getTranslations } from "@/lib/i18n/request";
import { LiveScreen } from "@/components/polar/live/live-screen";
import { homePathForUser, requireUser, userHasManage } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("polar");
    return { title: t("live.title") };
}

/** Every Code session on one screen. The sessions are read by the screen, so
 *  the page draws before they arrive. */
export default async function PolarLivePage() {
    const user = await requireUser();
    if (!(await polarAccessFor(user.id)).use) redirect(await homePathForUser(user));
    return (
        <div className={cn(PAGE_FILL, "flex min-w-0 flex-col")}>
            <LiveScreen canRead={await userHasManage(user, "agents.read")} />
        </div>
    );
}
