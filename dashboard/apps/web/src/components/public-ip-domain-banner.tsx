"use client";

/**
 * This page is open on the server's bare public address, and Polaris now has a
 * domain. Offers the move in one button, to the same page on the domain, rather
 * than leaving the browser on an address with a self-signed certificate.
 * Dismissed per domain, in this browser.
 */

import { Button } from "@polaris/ui";
import { Globe, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useLiveRead } from "@/components/use-live-resource";
import { publicIpv4Host } from "@/lib/public-ip-access-token";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { publicIpDomainAction } from "@/app/(app)/public-ip-domain-actions";

const REFRESH_MS = 10 * 60_000;
const DISMISSED = "polaris.publicIpDomain.dismissed";

export function PublicIpDomainBanner() {
    const t = useTranslations("components");
    const [onIp, setOnIp] = useState(false);
    const [dismissed, setDismissed] = useState<string | null>(null);
    useEffect(() => {
        setOnIp(publicIpv4Host(window.location.host) !== null);
        try {
            setDismissed(localStorage.getItem(DISMISSED));
        } catch {
            // Private mode: nothing remembered.
        }
    }, []);

    const load = useCallback(() => publicIpDomainAction(), []);
    const { data: domain } = useLiveRead<string | null>({
        load,
        cacheKey: "public-ip-domain",
        intervalMs: REFRESH_MS,
        enabled: onIp
    });
    if (!onIp || !domain || dismissed === domain) return null;

    const dismiss = () => {
        setDismissed(domain);
        try {
            localStorage.setItem(DISMISSED, domain);
        } catch {
            // Private mode: hidden for as long as the page lives.
        }
    };
    const move = () => {
        const { pathname, search, hash } = window.location;
        window.location.assign(`https://${domain}${pathname}${search}${hash}`);
    };

    return (
        <div
            role="status"
            className="flex flex-wrap items-start gap-x-3 gap-y-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm sm:gap-y-2 sm:px-3 sm:py-2"
        >
            <Globe className="mt-0.5 size-4 shrink-0" aria-hidden />
            <div className="min-w-0 grow basis-56">
                <p className="font-medium break-words">{t("publicIpDomain.title", { domain })}</p>
                <p className="mt-0.5 text-xs break-words text-muted-foreground">{t("publicIpDomain.body")}</p>
            </div>
            <Button type="button" size="sm" onClick={move}>
                {t("publicIpDomain.switch")}
            </Button>
            <button
                type="button"
                aria-label={t("publicIpDomain.dismiss")}
                title={t("publicIpDomain.dismiss")}
                className="-m-1.5 inline-flex size-11 shrink-0 items-center justify-center rounded opacity-70 hover:opacity-100 sm:m-0 sm:size-7"
                onClick={dismiss}
            >
                <X className="size-4 shrink-0" aria-hidden />
            </button>
        </div>
    );
}
