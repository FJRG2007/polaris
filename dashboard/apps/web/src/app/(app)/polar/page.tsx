import type { Metadata } from "next";
import { PAGE_BLEED, cn } from "@polaris/ui";
import { redirect } from "next/navigation";
import { polarAccessFor } from "@/lib/polar/access";
import { Messages } from "@/components/i18n/messages";
import { homePathForUser, requireUser } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { popOutLayout } from "@/lib/polar/workbench/pop-out";
import { readWorkbench } from "@/lib/polar/workbench/store";
import { PolarWorkbench } from "@/components/polar/workbench/workbench";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("polar");
    return { title: t("page.title") };
}

/** Polar as a page of its own: the conversations and sessions left open. */
export default async function PolarPage({
    searchParams
}: {
    searchParams: Promise<{ pop?: string | string[]; from?: string | string[]; title?: string | string[] }>;
}) {
    const user = await requireUser();
    const query = await searchParams;
    // A window of one tab reads no saved layout and stores none.
    const popped = popOutLayout(query);
    const [access, first] = await Promise.all([
        polarAccessFor(user.id),
        popped ? { layout: popped, revision: 0 } : readWorkbench(user.id)
    ]);
    if (!access.use) redirect(await homePathForUser(user));
    return (
        <div className={cn(PAGE_BLEED, "flex bg-surface")}>
            {/* An agent's schedule is the cron field Deploy uses, with its own words. */}
            <Messages namespaces={["deployConfig"]}>
                <PolarWorkbench
                    first={first}
                    saves={!popped && !user.viewingAs}
                    solo={popped ? { from: typeof query.from === "string" ? query.from : "" } : null}
                    userId={user.id}
                    userName={user.name}
                />
            </Messages>
        </div>
    );
}
