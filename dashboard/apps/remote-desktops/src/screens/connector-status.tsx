"use client";

/**
 * Where a tailnet path's connector stands, on its row in Networks: connected
 * (and as which machine), starting, waiting for a sign-in - with the link to
 * sign it in, for whoever manages the path - or stopped, with the button that
 * starts it. Read again every few seconds while it is on its way, so the row
 * turns Connected by itself once the sign-in is done.
 */

import { Button } from "@polaris/ui";
import { ExternalLink } from "lucide-react";
import { unwrap, useRemoteT } from "./i18n";
import * as actions from "../actions/computers";
import type { ConnectorView } from "../model/networks";
import { useCallback, useEffect, useState } from "react";

/** How often a connector that is on its way is read again. */
const SETTLING_MS = 5_000;

export function ConnectorStatus({ pathId, manageable }: { pathId: string; manageable: boolean }) {
    const t = useRemoteT();
    const [status, setStatus] = useState<ConnectorView | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [starting, setStarting] = useState(false);

    const read = useCallback(async () => {
        try {
            setStatus((await unwrap(() => actions.pathStatusAction({ id: pathId }), t("reach.checkFailed"))).status);
            setError(null);
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : t("reach.checkFailed"));
        }
    }, [pathId, t]);

    useEffect(() => {
        void read();
    }, [read]);

    const settling = status?.state === "starting" || status?.state === "needs-login";
    useEffect(() => {
        if (!settling) return;
        const timer = setTimeout(() => void read(), SETTLING_MS);
        return () => clearTimeout(timer);
    }, [settling, status, read]);

    const start = async () => {
        setStarting(true);
        try {
            await unwrap(() => actions.startPathAction({ id: pathId }), t("errors.generic"));
            setStatus((current) => (current ? { ...current, state: "starting" } : current));
            setError(null);
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : t("errors.generic"));
        } finally {
            setStarting(false);
        }
    };

    if (error) return <span className="text-xs text-danger">{error}</span>;
    if (!status) return <span className="text-xs text-muted-foreground">{t("reach.checking")}</span>;
    const label = status.state === "connected" && status.host ? t("networks.connectedAs", { host: status.host }) : t(`networks.connector.${status.state}`);
    return (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className={`truncate text-xs ${status.state === "connected" ? "text-success" : "text-muted-foreground"}`} title={label}>
                {label}
            </span>
            {status.loginUrl ? (
                <Button asChild size="sm" variant="outline" title={t("networks.signInBody")}>
                    <a href={status.loginUrl} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className="size-4 shrink-0" aria-hidden />
                        {t("networks.signIn")}
                    </a>
                </Button>
            ) : null}
            {manageable && (status.state === "off" || status.state === "stopped") ? (
                <Button size="sm" variant="outline" aria-disabled={starting} onClick={() => void (starting ? undefined : start())}>
                    {t("networks.start")}
                </Button>
            ) : null}
        </span>
    );
}
