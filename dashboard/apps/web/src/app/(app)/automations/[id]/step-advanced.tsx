"use client";

/** The fold under a step's settings for what the engine needs and a person rarely does. */

import type { ReactNode } from "react";
import { AdvancedBox } from "./advanced-box";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function StepAdvanced({
    defaultOpen,
    children
}: {
    defaultOpen?: boolean;
    children: ReactNode;
}) {
    const t = useTranslations("automations");
    return (
        <AdvancedBox title={t("editor.advanced")} defaultOpen={defaultOpen}>
            {children}
            <p className="break-words text-xs text-foreground-subtle">{t("stepPanel.pickerHint")}</p>
        </AdvancedBox>
    );
}
