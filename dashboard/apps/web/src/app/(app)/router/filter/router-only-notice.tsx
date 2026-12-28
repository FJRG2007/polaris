"use client";

/**
 * Said when every lookup comes from the router: rules for a device or a network
 * cannot match. The button makes each network's devices ask the filter directly.
 */

import { Button } from "@polaris/ui";
import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { dnsRouterOnlyAction } from "./actions";
import { useForceFilter } from "./use-force-filter";
import type { RouterOnly } from "@/lib/dns-blocker/not-reached";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function RouterOnlyNotice() {
    const t = useTranslations("dnsBlocker");
    const [found, setFound] = useState<RouterOnly | null>(null);
    const [done, setDone] = useState(false);
    const { force, forcing, error, confirmElement } = useForceFilter(() => setDone(true));

    useEffect(() => {
        let gone = false;
        void dnsRouterOnlyAction()
            .then((result) => {
                if (!gone && result.error === undefined) setFound(result.found);
            })
            .catch(() => undefined);
        return () => {
            gone = true;
        };
    }, []);

    if (!found) return null;
    const pending = !done && found.routerIds.length > 0;

    return (
        <div className="flex flex-col gap-2 rounded-md border border-warning-edge bg-warning-soft p-3">
            <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-[1_1_16rem] text-sm text-warning-ink">
                    {t(pending ? "routerOnly.body" : "routerOnly.waiting", {
                        address: found.address
                    })}
                </p>
                {pending ? (
                    <Button
                        className="ms-auto shrink-0"
                        variant="secondary"
                        disabled={forcing}
                        onClick={() =>
                            void force(
                                found.routerIds.map((routerId) => ({ routerId, networkIds: [] }))
                            )
                        }
                    >
                        {forcing ? <Loader2 className="size-4 shrink-0 animate-spin" /> : null}
                        {t("routerOnly.fix")}
                    </Button>
                ) : null}
            </div>
            {confirmElement}
            {error ? (
                <p role="alert" className="text-sm text-danger-ink">
                    {error}
                </p>
            ) : null}
        </div>
    );
}
