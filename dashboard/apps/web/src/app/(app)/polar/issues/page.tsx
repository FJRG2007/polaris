import type { Metadata } from "next";
import { PAGE_FILL, cn } from "@polaris/ui";
import { redirect } from "next/navigation";
import { polarAccessFor } from "@/lib/polar/access";
import { getTranslations } from "@/lib/i18n/request";
import { homePathForUser, requireUser } from "@/lib/session";
import { IssuesScreen } from "@/components/polar/issues/issues-screen";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("polar");
    return { title: t("issues.title") };
}

/** The issues of the person's repositories; read by the screen itself. */
export default async function PolarIssuesPage() {
    const user = await requireUser();
    if (!(await polarAccessFor(user.id)).use) redirect(await homePathForUser(user));
    return (
        <div className={cn(PAGE_FILL, "flex min-w-0 flex-col")}>
            <IssuesScreen />
        </div>
    );
}
