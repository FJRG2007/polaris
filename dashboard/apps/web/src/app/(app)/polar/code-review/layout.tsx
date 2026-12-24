/** Polar's Code review section: its heading and the pages beneath it. */

import Link from "next/link";
import type { ReactNode } from "react";
import type { Metadata } from "next";
import { SectionNav } from "./section-nav";
import { requireCodeReviewReader } from "./access";
import { ChevronLeft } from "lucide-react";
import { cn, settingType } from "@polaris/ui";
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
    return (
        // The reviewer's cards are the repository bot's, in its words; the
        // model picker is Polar's and Deploy's.
        <Messages namespaces={["agents", "deployConfig", "admin", "polar", "components"]}>
            <div className="mx-auto flex w-full min-w-0 max-w-5xl flex-col gap-4">
                <div className="flex min-w-0 flex-col gap-1">
                    {polar ? (
                        <Link
                            href="/polar"
                            className={cn(
                                "inline-flex w-fit items-center gap-1 text-muted-foreground hover:text-foreground",
                                settingType.small
                            )}
                        >
                            <ChevronLeft className="size-3.5 shrink-0" aria-hidden />
                            {t("page.title")}
                        </Link>
                    ) : null}
                    <h1 className="text-base font-semibold tracking-tight">
                        {t("codeReview.title")}
                    </h1>
                    <p className={settingType.hint}>{t("codeReview.intro")}</p>
                </div>
                <SectionNav polar={polar} />
                {children}
            </div>
        </Messages>
    );
}
