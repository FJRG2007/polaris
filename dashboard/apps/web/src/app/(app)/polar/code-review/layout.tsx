/** Polar's Code review section: its heading and the pages beneath it. */

import { PAGE_COLUMN } from "@/lib/polar/page-column";
import type { ReactNode } from "react";
import type { Metadata } from "next";
import { SectionNav } from "./section-nav";
import { requireCodeReviewAccess } from "./access";
import { GitPullRequest } from "lucide-react";
import { CodeScreenHeader } from "@/components/polar/session-lifecycle/code-screen-header";
import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("polar");
    return { title: t("codeReview.title") };
}

export default async function CodeReviewLayout({ children }: { children: ReactNode }) {
    const [, t] = await Promise.all([requireCodeReviewAccess(), getTranslations("polar")]);
    return (
        // The reviewer's cards are the repository bot's, in its words; the
        // model picker is Polar's and Deploy's.
        <Messages namespaces={["agents", "deployConfig", "admin", "polar", "components"]}>
            <div className={PAGE_COLUMN}>
                <CodeScreenHeader icon={<GitPullRequest />} title={t("codeReview.title")} />
                <p className="text-sm text-muted-foreground">{t("codeReview.intro")}</p>
                <SectionNav />
                {children}
            </div>
        </Messages>
    );
}
