"use client";

/** A read that failed, said with the way out: asking again, from where it failed. */

import * as ui from "@polaris/ui";
import { RefreshCw } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function ReadFailure({ error, onRetry }: { error: string | null; onRetry: () => void }) {
    const t = useTranslations("router");
    if (!error) return null;
    return (
        <div role="alert" className="flex min-w-0 flex-wrap items-center gap-2">
            <p className="min-w-0 text-sm text-danger">{error}</p>
            <ui.Button size="sm" variant="outline" onClick={onRetry}>
                <RefreshCw className="size-4" aria-hidden />
                {t("tryAgain")}
            </ui.Button>
        </div>
    );
}
