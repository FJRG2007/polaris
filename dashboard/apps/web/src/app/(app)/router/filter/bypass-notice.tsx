"use client";

/**
 * Whether the routers are sending devices to the filter or going round it
 * because it is down. The routers switch by themselves; this says which it is.
 */

import { dnsBypassAction } from "./actions";
import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

const EVERY_MS = 30_000;

export function BypassNotice() {
    const t = useTranslations("dnsBlocker");
    const [routers, setRouters] = useState<
        { id: string; name: string; since: string | null }[]
    >([]);

    useEffect(() => {
        const read = async () => {
            const result = await dnsBypassAction().catch(() => null);
            if (result && result.error === undefined) setRouters(result.routers);
        };
        void read();
        const timer = setInterval(() => void read(), EVERY_MS);
        return () => clearInterval(timer);
    }, []);

    return routers.map((router) =>
        router.since ? (
            <p
                key={router.id}
                role="status"
                className="rounded-md border border-warning-edge bg-warning-soft p-3 text-sm text-warning-ink"
            >
                {t("bypass.down", {
                    router: router.name,
                    since: new Date(router.since).toLocaleString()
                })}
            </p>
        ) : (
            <p key={router.id} role="status" className="text-sm text-muted-foreground">
                {t("bypass.filtering", { router: router.name })}
            </p>
        )
    );
}
