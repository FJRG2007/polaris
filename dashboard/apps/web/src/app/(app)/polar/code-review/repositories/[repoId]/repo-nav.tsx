"use client";

/**
 * The sections of one repository, as links: each is a page of its own, so the
 * back button, a copied address and a refresh all land where the person was.
 * A row that scrolls sideways instead of wrapping, so nine labels never stack.
 */

import Link from "next/link";
import { ScrollRow, cn, settingType } from "@polaris/ui";
import { usePathname } from "next/navigation";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { REPO_SECTIONS, repoPath, type RepoSection } from "./sections";

export function RepoNav({ repoId }: { repoId: string }) {
    const t = useTranslations("agents");
    const pathname = usePathname();
    const entries: Array<{ id: "overview" | RepoSection; href: string }> = [
        { id: "overview", href: repoPath(repoId) },
        ...REPO_SECTIONS.map((section) => ({ id: section, href: repoPath(repoId, section) }))
    ];
    return (
        <nav aria-label={t("repoPage.nav")}>
            <ScrollRow as="ul" className="no-scrollbar flex gap-1 border-b border-border">
                {entries.map((entry) => {
                    const active = pathname === entry.href;
                    return (
                        <li key={entry.id}>
                            <Link
                                href={entry.href}
                                aria-current={active ? "page" : undefined}
                                className={cn(
                                    "-mb-px block whitespace-nowrap border-b-2 px-3 py-2 transition-colors",
                                    settingType.body,
                                    active
                                        ? "border-primary font-medium text-foreground"
                                        : "border-transparent text-muted-foreground hover:text-foreground"
                                )}
                            >
                                {t(`repoPage.sections.${entry.id}`)}
                            </Link>
                        </li>
                    );
                })}
            </ScrollRow>
        </nav>
    );
}
