"use client";

/** The options a network technician expects, folded away so the simple path stays short. */

import { ChevronRight } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function AdvancedSection({
    children,
    className = "",
    open = false
}: {
    children: React.ReactNode;
    className?: string;
    /** Starts unfolded, for a saved setting that lives in here. */
    open?: boolean;
}) {
    const t = useTranslations("router");
    return (
        <details open={open || undefined} className={`group min-w-0 rounded-md border border-border ${className}`}>
            <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
                <ChevronRight
                    className="size-4 shrink-0 transition-transform group-open:rotate-90"
                    aria-hidden
                />
                {t("equipment.advanced")}
            </summary>
            <div className="grid min-w-0 grid-cols-1 gap-3 border-t border-border p-3 sm:grid-cols-2">
                {children}
            </div>
        </details>
    );
}
