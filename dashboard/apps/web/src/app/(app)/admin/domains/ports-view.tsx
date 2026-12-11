"use client";

/**
 * The Ports page's body. The card draws nothing when nothing on this server needs
 * it, and nothing while its first read is out - so until it has said which, a
 * card-shaped skeleton holds its place, and the empty note appears only once it
 * has answered with nothing to show. The ports game servers answer on live in the
 * Game servers app's settings, so this page says nothing about games when that
 * app is not installed.
 */

import { cn, settingType, Skeleton } from "@polaris/ui";
import { useCallback, useState } from "react";
import { CallPortsCard } from "./call-ports-card";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function PortsView() {
    const t = useTranslations("admin");
    const [call, setCall] = useState<boolean | null>(null);
    const onCall = useCallback((shown: boolean) => setCall(shown), []);

    return (
        <div className="flex w-full flex-col gap-6">
            <CallPortsCard onKnown={onCall} />
            {call === null ? <CardSkeleton /> : null}
            {call === false ? (
                <p className={cn(settingType.body, "text-muted-foreground")}>{t("domains.pages.ports.empty")}</p>
            ) : null}
        </div>
    );
}

/** A port card's shape while its read is out: a heading, a line, a few rows. */
function CardSkeleton() {
    return (
        <div data-testid="ports-skeleton" className="flex flex-col gap-3">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-3.5 w-full max-w-xl" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-4/5" />
        </div>
    );
}
