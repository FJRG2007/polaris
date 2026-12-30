"use client";

import { Button, EmptyState } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

export default function RunnersError({ reset }: { reset: () => void }) {
    const t = useTranslations("runners");
    return (
        <EmptyState
            title={t("status.failed")}
            description={t("status.failedHint")}
            action={
                <Button size="sm" onClick={reset}>
                    {t("status.retry")}
                </Button>
            }
        />
    );
}
