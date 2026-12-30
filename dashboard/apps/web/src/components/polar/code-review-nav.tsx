"use client";

/**
 * Code review's pages, nested under its row in Polar's sidebar, and the pages of
 * the repository on screen nested under Repositories.
 */

import Link from "next/link";
import { cn } from "@polaris/ui";
import { usePathname } from "next/navigation";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CODE_REVIEW_PAGES, codeReviewPagePath } from "@/app/(app)/polar/code-review/pages";
import { REPO_SECTIONS, repoPath } from "@/app/(app)/polar/code-review/repositories/[repoId]/sections";

function Row({ href, current, label }: { href: string; current: boolean; label: string }) {
    return (
        <li className="min-w-0">
            <Link
                href={href}
                prefetch={false}
                aria-current={current ? "page" : undefined}
                className={cn(
                    "block min-w-0 truncate rounded-md px-2 py-1 text-[0.8125rem] leading-5 text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    current && "bg-primary/15 font-medium text-foreground hover:bg-primary/15"
                )}
                title={label}
            >
                {label}
            </Link>
        </li>
    );
}

export function CodeReviewNav() {
    const t = useTranslations("polar");
    const repo = useTranslations("agents");
    const pathname = usePathname() ?? "";
    const repoId = /^\/polar\/code-review\/repositories\/([^/]+)/.exec(pathname)?.[1];
    return (
        <nav aria-label={t("codeReview.title")} className="min-w-0">
            <ul className="ms-4 flex min-w-0 flex-col gap-0.5 border-s border-border ps-2">
                {CODE_REVIEW_PAGES.map((page) => {
                    const href = codeReviewPagePath(page);
                    const under = page !== "overview" && pathname.startsWith(`${href}/`);
                    const inRepo = page === "repositories" && repoId;
                    return (
                        <div key={page} className="contents">
                            <Row
                                href={href}
                                current={pathname === href || (under && !inRepo)}
                                label={t(`codeReview.pages.${page}`)}
                            />
                            {inRepo ? (
                                <li className="min-w-0">
                                    <ul
                                        aria-label={repo("repoPage.nav")}
                                        className="ms-2 flex min-w-0 flex-col gap-0.5 border-s border-border ps-2"
                                    >
                                        {[undefined, ...REPO_SECTIONS].map((section) => {
                                            const to = repoPath(repoId, section);
                                            return (
                                                <Row
                                                    key={section ?? "overview"}
                                                    href={to}
                                                    current={pathname === to}
                                                    label={repo(`repoPage.sections.${section ?? "overview"}`)}
                                                />
                                            );
                                        })}
                                    </ul>
                                </li>
                            ) : null}
                        </div>
                    );
                })}
            </ul>
        </nav>
    );
}
