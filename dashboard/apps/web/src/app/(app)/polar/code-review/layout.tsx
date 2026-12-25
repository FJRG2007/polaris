/** Polar's Code review section: its heading and the pages beneath it. */

import type { ReactNode } from "react";
import type { Metadata } from "next";
import { SectionNav } from "./section-nav";
import { requireCodeReviewReader } from "./access";
import { PAGE_BLEED, PageHeader, cn } from "@polaris/ui";
import { PolarSideFrame } from "@/components/polar/polar-side-frame";
import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("polar");
    return { title: t("codeReview.title") };
}

export default async function CodeReviewLayout({ children }: { children: ReactNode }) {
    const [{ polar }, t] = await Promise.all([
        requireCodeReviewReader(),
        getTranslations("polar")
    ]);
    const body = (
        <div className="mx-auto flex w-full min-w-0 max-w-5xl flex-col gap-4">
            <PageHeader title={t("codeReview.title")} description={t("codeReview.intro")} />
            <SectionNav polar={polar} />
            {children}
        </div>
    );
    return (
        // The reviewer's cards are the repository bot's, in its words; the
        // model picker is Polar's and Deploy's.
        <Messages namespaces={["agents", "deployConfig", "admin", "polar", "components"]}>
            <div className={cn(PAGE_BLEED, "flex bg-card")}>
                {/* Polar's side list only for whoever may use Polar; a reader
                    of the reviews alone gets the section by itself. */}
                {polar ? <PolarSideFrame>{body}</PolarSideFrame> : body}
            </div>
        </Messages>
    );
}
