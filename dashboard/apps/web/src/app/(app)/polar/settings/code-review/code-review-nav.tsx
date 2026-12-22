"use client";

/**
 * The pages of code review, as links. Left out on one repository's own pages,
 * which carry their own row and a way back.
 */

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ScrollRow, cn, settingType } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

const ROOT = "/polar/settings/code-review";
const PAGES = ["repositories", "runs", "orchestration", "defaults"] as const;

export function CodeReviewNav() {
    const t = useTranslations("agents");
    const pathname = usePathname();
    const here = pathname.slice(ROOT.length + 1).split("/")[0] || "repositories";
    if (here !== "setup" && !(PAGES as readonly string[]).includes(here)) return null;
    return (
        <nav aria-label={t("tabs.label")}>
            <ScrollRow as="ul" className="no-scrollbar flex gap-1 border-b border-border">
                {PAGES.map((page) => {
                    const active = page === here;
                    return (
                        <li key={page}>
                            <Link
                                href={page === "repositories" ? ROOT : `${ROOT}/${page}`}
                                aria-current={active ? "page" : undefined}
                                className={cn(
                                    "-mb-px block whitespace-nowrap border-b-2 px-3 py-2 transition-colors",
                                    settingType.body,
                                    active
                                        ? "border-primary font-medium text-foreground"
                                        : "border-transparent text-muted-foreground hover:text-foreground"
                                )}
                            >
                                {t(`tabs.${page}`)}
                            </Link>
                        </li>
                    );
                })}
            </ScrollRow>
        </nav>
    );
}
