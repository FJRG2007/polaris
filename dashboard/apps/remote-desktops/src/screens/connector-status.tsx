"use client";

/**
 * Where a tailnet path's connector stands, on its row in Networks: connected
 * (and as which machine), starting, waiting for a sign-in - with the link to
 * sign it in, for whoever manages the path - or stopped, with the button that
 * starts it. Read again every 2 s while it is on its way, at once when the
 * reader comes back from the sign-in tab, and on through a failed read (with
 * a backoff) instead of stopping, so the row turns Connected within seconds
 * of the sign-in. The cadence is connectorPollDelay (model/networks.ts).
 */

import { Button } from "@polaris/ui";
import { ExternalLink } from "lucide-react";
import { unwrap, useRemoteT } from "./i18n";
import * as actions from "../actions/computers";
import { connectorPollDelay, type ConnectorView } from "../model/networks";
import { useCallback, useEffect, useRef, useState } from "react";

export function ConnectorStatus({ pathId, manageable }: { pathId: string; manageable: boolean }) {
    const t = useRemoteT();
    const [status, setStatus] = useState<ConnectorView | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [starting, setStarting] = useState(false);
    const [failures, setFailures] = useState(0);
    /** Bumped after every read, so the next one is scheduled from its answer. */
    const [reads, setReads] = useState(0);
    const inFlight = useRef(false);
    /** When the connector started on its way to Connected, for the 2 s window. */
    const settlingSince = useRef(Date.now());

    const read = useCallback(async () => {
        if (inFlight.current) return;
        inFlight.current = true;
        try {
            const next = (await unwrap(() => actions.pathStatusAction({ id: pathId }), t("reach.checkFailed"))).status;
            setStatus((current) => {
                if (current?.state !== next.state) settlingSince.current = Date.now();
                return next;
            });
            setError(null);
            setFailures(0);
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : t("reach.checkFailed"));
            setFailures((count) => count + 1);
        } finally {
            inFlight.current = false;
            setReads((count) => count + 1);
        }
    }, [pathId, t]);

    useEffect(() => {
        void read();
    }, [read]);

    const state = status?.state ?? null;
    useEffect(() => {
        if (reads === 0) return;
        const delay = connectorPollDelay(state, Date.now() - settlingSince.current, failures);
        if (delay === null) return;
        const timer = setTimeout(() => void read(), delay);
        return () => clearTimeout(timer);
    }, [reads, state, failures, read]);

    // A hidden tab's timers are throttled to a minute or more, and the sign-in
    // happens in another tab: read again the moment this one is looked at.
    useEffect(() => {
        const again = () => {
            if (document.visibilityState === "visible") void read();
        };
        document.addEventListener("visibilitychange", again);
        window.addEventListener("focus", again);
        return () => {
            document.removeEventListener("visibilitychange", again);
            window.removeEventListener("focus", again);
        };
    }, [read]);

    const start = async () => {
        setStarting(true);
        try {
            await unwrap(() => actions.startPathAction({ id: pathId }), t("errors.generic"));
            settlingSince.current = Date.now();
            setStatus((current) => (current ? { ...current, state: "starting" } : current));
            setError(null);
            void read();
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : t("errors.generic"));
        } finally {
            setStarting(false);
        }
    };

    if (error && !status) return <span className="text-xs text-danger">{error}</span>;
    if (!status) return <span className="text-xs text-muted-foreground">{t("reach.checking")}</span>;
    const label = status.state === "connected" && status.host ? t("networks.connectedAs", { host: status.host }) : t(`networks.connector.${status.state}`);
    return (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className={`truncate text-xs ${status.state === "connected" ? "text-success" : "text-muted-foreground"}`} title={label}>
                {label}
            </span>
            {error ? (
                <span className="truncate text-xs text-danger" title={error}>
                    {error}
                </span>
            ) : null}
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
