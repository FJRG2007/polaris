/** Polar's Code review section: its heading and the pages beneath it. */

import type { ReactNode } from "react";
import type { Metadata } from "next";
import { SectionNav } from "./section-nav";
import { requireCodeReviewAccess } from "./access";
import { PAGE_BLEED, cn } from "@polaris/ui";
import { requireUser } from "@/lib/session";
import { GitPullRequest } from "lucide-react";
import { readWorkbench } from "@/lib/polar/workbench/store";
import { CodeScreenHeader } from "@/components/polar/session-lifecycle/code-screen-header";
import { PolarSideFrame } from "@/components/polar/polar-side-frame";
import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("polar");
    return { title: t("codeReview.title") };
}

export default async function CodeReviewLayout({ children }: { children: ReactNode }) {
    const [, t, user] = await Promise.all([
        requireCodeReviewAccess(),
        getTranslations("polar"),
        requireUser()
    ]);
    const first = await readWorkbench(user.id);
    return (
        // The reviewer's cards are the repository bot's, in its words; the
        // model picker is Polar's and Deploy's.
        <Messages namespaces={["agents", "deployConfig", "admin", "polar", "components"]}>
            <div className={cn(PAGE_BLEED, "flex bg-card")}>
                <PolarSideFrame first={first} saves={!user.viewingAs} userId={user.id}>
                    <div className="mx-auto flex w-full min-w-0 max-w-5xl flex-col gap-4">
                        <CodeScreenHeader
                            icon={<GitPullRequest />}
                            title={t("codeReview.title")}
                        />
                        <p className="text-sm text-muted-foreground">{t("codeReview.intro")}</p>
                        <SectionNav />
                        {children}
                    </div>
                </PolarSideFrame>
            </div>
        </Messages>
    );
}
