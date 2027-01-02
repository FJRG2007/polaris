"use client";

/**
 * "Paid Apple account" on the phones card: enroll this iPhone, then install the
 * app signed for this Polaris. Asks where the member stands when it is opened,
 * and keeps asking while something is being made.
 */

import { Button } from "@polaris/ui";
import { Download, Loader2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useAppUrl } from "@/components/app-url";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CopyLine } from "@polaris/ui/account-downloads/copy-line";
import { APPLE_DEVICE_LIMIT, type InstallView } from "@/lib/ios-install/shared";

const POLL_MS = 4000;
/** What can change on its own, and how soon to look. */
const POLL: Partial<Record<InstallView["state"], number>> = {
    preparing: POLL_MS,
    processing: 60_000,
    failed: 60_000,
    enroll: 10_000
};
const LINK = "text-primary underline";

export function IosPaidInstall() {
    const t = useTranslations("account");
    const [view, setView] = useState<InstallView | null>(null);
    const [unreachable, setUnreachable] = useState(false);
    const [returned, setReturned] = useState<string | null>(null);
    // Opened on another device, so the public address and not this browser's.
    const address = `${useAppUrl()}/account/downloads?ios=paid#mobile`;

    const load = useCallback(async () => {
        try {
            const response = await fetch("/api/mobile/ios/status", { cache: "no-store" });
            if (!response.ok) throw new Error();
            setView((await response.json()) as InstallView);
            setUnreachable(false);
        } catch {
            setUnreachable(true);
        }
    }, []);

    useEffect(() => {
        setReturned(new URLSearchParams(window.location.search).get("ios"));
        void load();
    }, [load]);

    useEffect(() => {
        const wait = view ? POLL[view.state] : undefined;
        if (!wait) return;
        const timer = window.setTimeout(() => void load(), wait);
        return () => window.clearTimeout(timer);
    }, [view, load]);

    if (!view) {
        return unreachable ? (
            <div className="flex flex-wrap items-center gap-2">
                <p className="text-muted-foreground">{t("downloads.mobile.paidUnreachable")}</p>
                <Button size="sm" variant="outline" onClick={() => void load()}>
                    {t("downloads.mobile.paidRetry")}
                </Button>
            </div>
        ) : (
            <Button size="sm" variant="outline" disabled aria-busy="true" className="self-start">
                <Loader2 className="size-4 animate-spin" /> {t("downloads.mobile.checking")}
            </Button>
        );
    }

    if (view.state === "off" || view.state === "insecure" || view.state === "unpublished") {
        return (
            <p className="text-muted-foreground">
                {t(`downloads.mobile.paidState.${view.state}`)}{" "}
                {view.admin && view.state !== "unpublished" ? (
                    <a href={view.state === "off" ? "/admin/integrations?configure=apple-signing" : "/admin/domains"} className={LINK}>
                        {t(`downloads.mobile.paidFix.${view.state}`)}
                    </a>
                ) : null}
            </p>
        );
    }

    return (
        <div className="flex min-w-0 flex-col gap-3">
            {returned === "failed" || returned === "full" ? (
                <p className="text-danger">{t(`downloads.mobile.paidReturn.${returned}`)}</p>
            ) : null}
            <ol className="flex min-w-0 list-decimal flex-col gap-3 ps-5">
                <li className="min-w-0">
                    <p>{t("downloads.mobile.paidStepEnroll")}</p>
                    <Button asChild size="sm" variant={view.devices.length ? "outline" : "primary"}>
                        <a href="/api/mobile/ios/enroll">{t("downloads.mobile.paidEnroll")}</a>
                    </Button>
                    <p className="text-xs text-muted-foreground">{t("downloads.mobile.paidEnrollHint")}</p>
                    {view.devices.length ? (
                        <p className="text-xs text-muted-foreground">
                            {t("downloads.mobile.paidDevices", {
                                devices: view.devices.map((device) => device.product).join(", ")
                            })}
                        </p>
                    ) : null}
                </li>
                <li className="min-w-0">
                    <p>{t("downloads.mobile.paidStepInstall")}</p>
                    {view.state === "ready" && view.installUrl ? (
                        <>
                            <Button asChild size="sm" variant="primary">
                                <a href={view.installUrl}>
                                    <Download className="size-4" /> {t("downloads.mobile.paidInstall")}
                                </a>
                            </Button>
                            <p className="text-xs text-muted-foreground">
                                {t("downloads.mobile.version", { version: view.version ?? "" })}
                            </p>
                        </>
                    ) : view.state === "enroll" ? (
                        <p className="text-muted-foreground">{t("downloads.mobile.paidState.enroll")}</p>
                    ) : (
                        <p className="flex min-w-0 items-center gap-2 text-muted-foreground" aria-live="polite">
                            {view.state === "preparing" ? <Loader2 className="size-4 shrink-0 animate-spin" /> : null}
                            <span className="min-w-0">{view.state === "preparing"
                                    ? t("downloads.mobile.paidState.preparing")
                                    : view.state === "processing"
                                      ? t("downloads.mobile.paidState.processing")
                                      : t("downloads.mobile.paidState.failed")}</span>
                        </p>
                    )}
                </li>
            </ol>
            <p className="text-xs text-muted-foreground">{t("downloads.mobile.paidOpenOnPhone")}</p>
            <CopyLine value={address} />
            <p className="text-xs text-muted-foreground">
                {t("downloads.mobile.paidSlots", {
                    iphones: view.iphoneCount,
                    ipads: view.ipadCount,
                    limit: APPLE_DEVICE_LIMIT
                })}
            </p>
        </div>
    );
}
