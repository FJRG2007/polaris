"use client";

/**
 * Said when the filter has had no lookups: devices are not using it. With a
 * router Polaris manages, a button forces their DNS to the filter; without one,
 * it names the address devices must be given. Every reader of the card it sits
 * in is an administrator, which is who the router action allows.
 */

import Link from "next/link";
import { Loader2 } from "lucide-react";
import { Button, CopyButton } from "@polaris/ui";
import { dnsFilterRouteAction } from "./actions";
import { useEffect, useState, useTransition } from "react";
import { useDnsBlocker } from "./dns-blocker-context";
import { useConfirm } from "@/components/confirm-dialog";
import { forceDnsAction } from "../equipment/ip-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { notReached, type FilterReach } from "@/lib/dns-blocker/not-reached";

export function FilterNotReachedNotice({ onForced }: { onForced: () => void }) {
    const t = useTranslations("dnsBlocker");
    const words = useTranslations("router");
    const [confirm, confirmElement] = useConfirm();
    const address = useDnsBlocker().status?.address ?? null;
    const [reach, setReach] = useState<FilterReach | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState(false);
    const [forcing, startForcing] = useTransition();

    useEffect(() => {
        let gone = false;
        void dnsFilterRouteAction().then((result) => {
            if (!gone && result.error === undefined) setReach(result.reach);
        });
        return () => {
            gone = true;
        };
    }, []);

    if (done)
        return (
            <p role="status" className="text-sm text-success-ink">
                {t("notReached.done")}
            </p>
        );
    const found = reach ? notReached(reach) : null;
    if (!found || (found.kind === "address" && !address)) return null;

    // Every device's DNS changes: asked first, as on the router's DNS screen.
    const force = async (routerIds: readonly string[]) => {
        const yes = await confirm({
            title: words("ipServices.forceFilter.confirmTitle"),
            description: words("ipServices.forceFilter.confirmBody"),
            confirmLabel: words("ipServices.forceFilter.confirm")
        });
        if (yes) forceNow(routerIds);
    };
    const forceNow = (routerIds: readonly string[]) =>
        startForcing(async () => {
            setError(null);
            for (const routerId of routerIds) {
                const result = await forceDnsAction({
                    routerId,
                    target: "filter",
                    enabled: true,
                    networkIds: []
                });
                if (result.error !== undefined) {
                    setError(result.error);
                    return;
                }
            }
            setDone(true);
            onForced();
        });

    return (
        <div className="flex flex-col gap-2 rounded-md border border-warning-edge bg-warning-soft p-3">
            <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-[1_1_16rem] text-sm text-warning-ink">
                    {found.kind === "address"
                        ? t("notReached.address")
                        : found.routerIds.length > 0
                          ? t("notReached.router")
                          : t("notReached.needsUpdate")}
                </p>
                {found.kind === "address" ? (
                    <span className="ms-auto inline-flex min-w-0 items-center gap-1">
                        <code className="truncate rounded bg-muted px-1.5 py-0.5 text-sm">
                            {address}
                        </code>
                        <CopyButton value={address!} />
                    </span>
                ) : found.routerIds.length > 0 ? (
                    <Button
                        className="ms-auto shrink-0"
                        variant="secondary"
                        disabled={forcing}
                        onClick={() => void force(found.routerIds)}
                    >
                        {forcing ? <Loader2 className="size-4 shrink-0 animate-spin" /> : null}
                        {t("notReached.force")}
                    </Button>
                ) : (
                    <Button asChild className="ms-auto shrink-0" variant="secondary">
                        <Link href="/router">{t("notReached.openRouter")}</Link>
                    </Button>
                )}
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
