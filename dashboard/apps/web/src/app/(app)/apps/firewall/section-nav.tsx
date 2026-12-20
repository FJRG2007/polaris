"use client";

/**
 * The pages of Firewall, as links. Each is its own route (`firewall-sections.ts`), so
 * a section reads only what it shows and can be linked to. The instance-wide ones are
 * left out for somebody who is not allowed to use them rather than offered and refused.
 */

import Link from "next/link";
import { cn, settingType } from "@polaris/ui";
import { usePathname } from "next/navigation";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { FIREWALL_SECTIONS } from "./firewall-sections";

export function FirewallSectionNav({ canOperate }: { canOperate: boolean }) {
    const pathname = usePathname();
    const t = useTranslations("firewall");
    const sections = FIREWALL_SECTIONS.filter((section) => canOperate || !section.operator);
    // Rules alone is not a choice.
    if (sections.length < 2) return null;
    return (
        <nav
            className="flex flex-wrap gap-1 border-b border-border pb-2"
            aria-label={t("nav.label")}
        >
            {sections.map((section) => {
                const current = pathname === section.path;
                return (
                    <Link
                        key={section.id}
                        href={section.path}
                        aria-current={current ? "page" : undefined}
                        className={cn(
                            settingType.body,
                            "whitespace-nowrap rounded-md px-2.5 py-1",
                            current
                                ? "bg-card font-medium text-foreground"
                                : "text-muted-foreground hover:bg-card hover:text-foreground"
                        )}
                    >
                        {t(`nav.${section.id}`)}
                    </Link>
                );
            })}
        </nav>
    );
}
