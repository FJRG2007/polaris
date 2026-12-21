"use client";

/**
 * The connector step of a tunnel site: the command to run on the origin's machine and
 * the connector's live state. The state is read again every few seconds until it is
 * seen connected, so the page moves on the moment the command starts working; after
 * that it keeps showing the last seen time and version, as a status and not a step.
 */

import { useRouter } from "next/navigation";
import { Badge, Button, CopyButton } from "@polaris/ui";
import { useDisplayFormat } from "@/components/display-format";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CONNECTOR_PLATFORMS, type ConnectorPlatform } from "@/lib/firewall/protected-site";
import type { ConnectorStatus } from "@/lib/firewall/site-connector";
import { checkSiteAction } from "./actions";

const POLL_MS = 5000;

export function ConnectorPanel({
    siteId,
    initial,
    commands,
    remove,
    nextHref
}: {
    siteId: string;
    initial: ConnectorStatus;
    /** One command per platform; null while Polaris cannot tell its own address. */
    commands: Readonly<Record<ConnectorPlatform, string>> | null;
    remove: string;
    nextHref: string;
}) {
    const t = useTranslations("firewall");
    const format = useDisplayFormat();
    const router = useRouter();
    const [status, setStatus] = useState(initial);
    const [platform, setPlatform] = useState<ConnectorPlatform>("linux");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const seen = useRef(initial.state === "connected");
    const alive = useRef(true);
    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);

    const refresh = useCallback(async (): Promise<void> => {
        setBusy(true);
        const result = await checkSiteAction({ id: siteId, step: "connector" });
        if (!alive.current) return;
        setBusy(false);
        if (!result.ok) return setError(result.error);
        setError(null);
        if (result.check.connector) setStatus(result.check.connector);
        // The pages after this one read the new fact.
        if (result.check.done && !seen.current) {
            seen.current = true;
            router.refresh();
        }
    }, [router, siteId]);

    useEffect(() => {
        const timer = setInterval(() => void refresh(), POLL_MS);
        return () => clearInterval(timer);
    }, [refresh]);

    const connected = status.state === "connected";
    const command = commands?.[platform] ?? null;
    const rows: [string, string][] = [
        [t("sites.connector.lastSeen"), status.lastSeen === null ? t("sites.connector.never") : format.dateTime(status.lastSeen)],
        [t("sites.connector.version"), status.version]
    ];

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
                <div role="tablist" aria-label={t("sites.connector.platform")} className="flex flex-wrap gap-1">
                    {CONNECTOR_PLATFORMS.map((option) => (
                        <Button
                            key={option}
                            type="button"
                            role="tab"
                            size="sm"
                            variant={platform === option ? "secondary" : "ghost"}
                            aria-selected={platform === option}
                            onClick={() => setPlatform(option)}
                        >
                            {t(`sites.connector.platforms.${option}`)}
                        </Button>
                    ))}
                </div>
                {command ? (
                    <div className="flex min-w-0 items-start gap-2 rounded-md border border-border p-3">
                        <code className="min-w-0 max-h-40 flex-1 overflow-auto overscroll-contain break-all font-mono text-xs">
                            {command}
                        </code>
                        <CopyButton value={command} />
                    </div>
                ) : (
                    <p className="text-sm text-warning">{t("sites.connector.noAddress")}</p>
                )}
                <p className="text-xs text-muted-foreground">
                    {t(platform === "linux" ? "sites.connector.hintLinux" : "sites.connector.hintDesktop")}
                </p>
            </div>

            <div
                role="status"
                aria-live="polite"
                className="flex flex-col gap-2 rounded-md border border-border p-3 text-sm"
            >
                <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{t("sites.connector.status")}</span>
                    <Badge
                        variant={
                            connected ? "success" : status.state === "offline" ? "danger" : "warning"
                        }
                    >
                        {t(`sites.connector.state.${status.state}`)}
                    </Badge>
                </div>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
                    {rows.map(([label, value]) => (
                        <div key={label} className="contents">
                            <dt className="text-muted-foreground">{label}</dt>
                            <dd className="min-w-0 truncate" title={value}>
                                {value}
                            </dd>
                        </div>
                    ))}
                </dl>
            </div>

            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void refresh()}>
                    {busy ? t("sites.connector.checking") : t("sites.connector.check")}
                </Button>
                {seen.current || connected ? (
                    <Button type="button" size="sm" onClick={() => router.push(nextHref)}>
                        {t("sites.connector.next")}
                    </Button>
                ) : null}
            </div>

            <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">{t("sites.connector.removeTitle")}</summary>
                <div className="mt-2 flex min-w-0 items-start gap-2">
                    <code className="min-w-0 flex-1 break-all font-mono">{remove}</code>
                    <CopyButton value={remove} />
                </div>
            </details>
        </div>
    );
}
