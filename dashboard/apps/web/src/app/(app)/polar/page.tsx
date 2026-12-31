import type { Metadata } from "next";
import { PAGE_BLEED, cn } from "@polaris/ui";
import { redirect } from "next/navigation";
import { polarAccessFor } from "@/lib/polar/access";
import { homePathForUser, requireUser } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { readWorkbench } from "@/lib/polar/workbench/store";
import { PolarWorkbench } from "@/components/polar/workbench/workbench";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("polar");
    return { title: t("page.title") };
}

/** Polar as a page of its own: the conversations and sessions left open. */
export default async function PolarPage() {
    const user = await requireUser();
    const [access, first] = await Promise.all([polarAccessFor(user.id), readWorkbench(user.id)]);
    if (!access.use) redirect(await homePathForUser(user));
    return (
        <div className={cn(PAGE_BLEED, "flex bg-surface")}>
            <PolarWorkbench first={first} saves={!user.viewingAs} userName={user.name} />
        </div>
    );
}
