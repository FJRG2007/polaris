"use client";

/**
 * Who answers for an instance's security: the administrator. Shown where a
 * default can be lowered - Updates and Security - so the sentence is read at
 * the moment it matters, not only in the terms.
 */

import { ShieldCheck } from "lucide-react";
import { cn, settingType } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function ResponsibilityNote({ className }: { className?: string }) {
    const t = useTranslations("admin");
    return (
        <section
            aria-labelledby="admin-responsibility"
            className={cn(
                "flex min-w-0 gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2",
                className
            )}
        >
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="flex min-w-0 flex-col gap-1">
                <h2 id="admin-responsibility" className={cn(settingType.body, "font-medium")}>
                    {t("responsibility.title")}
                </h2>
                <p className={settingType.hint}>{t("responsibility.body")}</p>
                <p className={settingType.hint}>{t("responsibility.lowering")}</p>
            </div>
        </section>
    );
}
