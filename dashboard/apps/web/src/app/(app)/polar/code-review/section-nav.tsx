"use client";

/** The section's pages as links, in a row that scrolls sideways when narrow. */

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ScrollRow, cn, settingType } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { AGENT_PAGES, CODE_REVIEW_PAGES, codeReviewPagePath } from "./pages";

export function SectionNav({ polar = true }: { polar?: boolean }) {
    const t = useTranslations("polar");
    const pathname = usePathname();
    return (
        <nav aria-label={t("codeReview.title")}>
            <ScrollRow as="ul" className="no-scrollbar flex gap-1 border-b border-border">
                {(polar ? CODE_REVIEW_PAGES : AGENT_PAGES).map((page) => {
                    const href = codeReviewPagePath(page);
                    const active =
                        page === "overview"
                            ? pathname === href
                            : pathname === href || pathname.startsWith(`${href}/`);
                    return (
                        <li key={page}>
                            <Link
                                href={href}
                                aria-current={active ? "page" : undefined}
                                className={cn(
                                    "-mb-px block whitespace-nowrap border-b-2 px-3 py-2 transition-colors",
                                    settingType.body,
                                    active
                                        ? "border-primary font-medium text-foreground"
                                        : "border-transparent text-muted-foreground hover:text-foreground"
                                )}
                            >
                                {t(`codeReview.pages.${page}`)}
                            </Link>
                        </li>
                    );
                })}
            </ScrollRow>
        </nav>
    );
}
