"use client";

/**
 * Said when every lookup comes from the router, so rules for a device or a
 * network cannot match. Polaris sends devices to the filter on its own: this
 * only says they are on their way, or why they are not and offers to retry.
 */

import { Button } from "@polaris/ui";
import { Loader2 } from "lucide-react";
import { useCallback, useEffect, useState, useTransition } from "react";
import { dnsRouterOnlyAction, dnsSendDevicesAction } from "./actions";
import type { RouterOnly } from "@/lib/dns-blocker/not-reached";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function RouterOnlyNotice() {
    const t = useTranslations("dnsBlocker");
    const [found, setFound] = useState<RouterOnly | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [retrying, startRetrying] = useTransition();

    const read = useCallback(async () => {
        const result = await dnsRouterOnlyAction().catch(() => null);
        if (result && result.error === undefined) setFound(result.found);
    }, []);

    useEffect(() => {
        void read();
    }, [read]);

    if (!found) return null;
    if (!found.problem)
        return (
            <p role="status" className="text-sm text-muted-foreground">
                {t("routerOnly.moving")}
            </p>
        );

    const retry = () =>
        startRetrying(async () => {
            setError(null);
            const result = await dnsSendDevicesAction();
            if (result.error !== undefined) setError(result.error);
            else await read();
        });

    return (
        <div className="flex flex-col gap-2 rounded-md border border-warning-edge bg-warning-soft p-3">
            <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-[1_1_16rem] text-sm text-warning-ink">
                    {t(`routerOnly.${found.problem}`, { address: found.address })}
                </p>
                <Button
                    className="ms-auto shrink-0"
                    variant="secondary"
                    disabled={retrying}
                    onClick={retry}
                >
                    {retrying ? <Loader2 className="size-4 shrink-0 animate-spin" /> : null}
                    {t("routerOnly.retry")}
                </Button>
            </div>
            {error ? (
                <p role="alert" className="text-sm text-danger-ink">
                    {error}
                </p>
            ) : null}
        </div>
    );
}
