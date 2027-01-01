"use client";

/** Whether project cards show what each site looks like. Only for whoever manages
 *  the servers, which are what take the pictures. */

import { useState, useTransition } from "react";
import { setPagePreviewsAction } from "./page-preview-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Card, CardBody, settingType, Switch } from "@polaris/ui";

export function PagePreviewsCard({ initial }: { initial: boolean }) {
    const t = useTranslations("deploySafety");
    const [on, setOn] = useState(initial);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();

    function turn(next: boolean) {
        setOn(next);
        setError(null);
        startTransition(async () => {
            const answer = await setPagePreviewsAction(next).catch(() => ({ error: t("previews.failed") }));
            if (!answer.error) return;
            setOn(!next);
            setError(answer.error);
        });
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-2">
                <div className="flex min-w-0 items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-col gap-1">
                        <h2 id="page-previews" className="text-sm font-medium">
                            {t("previews.title")}
                        </h2>
                        <p id="page-previews-hint" className="text-sm text-muted-foreground">
                            {t("previews.hint")}
                        </p>
                    </div>
                    <Switch
                        checked={on}
                        disabled={pending}
                        onChange={turn}
                        aria-labelledby="page-previews"
                        aria-describedby="page-previews-hint"
                    />
                </div>
                {error && (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                )}
            </CardBody>
        </Card>
    );
}
