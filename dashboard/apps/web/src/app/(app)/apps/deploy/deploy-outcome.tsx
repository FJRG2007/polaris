"use client";

/** What a finished deploy leaves the reader with: that it is live, how long it
 *  took, and the address to open. */

import { Button } from "@polaris/ui";
import type { ProjectApp } from "./deploy-view";
import { primaryDomain } from "./domain-rank";
import { stepDuration } from "./deploy-stepper";
import { CircleCheck, ExternalLink } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function DeployOutcome({
    app,
    seconds
}: {
    app: Pick<ProjectApp, "domains" | "ipUrl">;
    seconds: number | null;
}) {
    const t = useTranslations("deployService");
    const domain = primaryDomain(app.domains);
    const address = domain ? `https://${domain.hostname}` : (app.ipUrl ?? null);
    return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-card px-3 py-2 text-sm">
            <CircleCheck className="size-4 shrink-0 text-success-ink" aria-hidden />
            <span className="font-medium">
                {seconds === null
                    ? t("steps.live")
                    : t("steps.liveIn", { time: stepDuration(seconds) })}
            </span>
            {address && (
                <>
                    <span
                        className="min-w-0 flex-1 basis-40 truncate text-muted-foreground"
                        title={address}
                    >
                        {address.replace(/^https?:\/\//, "")}
                    </span>
                    <Button asChild size="sm" variant="outline">
                        <a href={address} target="_blank" rel="noreferrer">
                            <ExternalLink className="size-4" /> {t("steps.open")}
                        </a>
                    </Button>
                </>
            )}
        </div>
    );
}
