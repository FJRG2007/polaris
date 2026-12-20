"use client";

/**
 * What is passing through a MikroTik router now: its connection table, busiest
 * first, a page at a time, filtered by protocol, address or device, with each
 * connection endable. The table is only read once opened and when asked again:
 * a busy router holds hundreds of thousands of rows.
 */

import * as ui from "@polaris/ui";
import * as actions from "./ip-actions";
import { ReadFailure } from "../read-failure";
import { formatBytes } from "@polaris/core";
import { useEffect, useRef, useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { Activity, Loader2, RefreshCw, X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ConnectionPage } from "@/lib/router/equipment/ros-internet";
import { CONNECTION_PAGE, CONNECTION_PROTOCOLS } from "@/lib/router/equipment/ros-internet";

type Protocol = (typeof CONNECTION_PROTOCOLS)[number] | "";
const ADDRESS = /^[0-9a-f.:]*$/i;

export function ConnectionsPanel({ routerId }: { routerId: string }) {
    const t = useTranslations("router");
    const [confirm, confirmElement] = useConfirm();
    const [open, setOpen] = useState(false);
    const [protocol, setProtocol] = useState<Protocol>("");
    const [src, setSrc] = useState("");
    const [dst, setDst] = useState("");
    const [client, setClient] = useState("");
    const [offset, setOffset] = useState(0);
    const [page, setPage] = useState<ConnectionPage | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [ending, setEnding] = useState<string | null>(null);
    /** Bumped to read again without a filter changing. */
    const [again, setAgain] = useState(0);
    const asking = useRef(0);
    /** The next read asks the router again instead of reusing the last one. */
    const fresh = useRef(false);
    const badAddress = !ADDRESS.test(src) || !ADDRESS.test(dst);

    useEffect(() => {
        if (!open || badAddress) return;
        const turn = ++asking.current;
        const timer = setTimeout(
            () => {
                setLoading(true);
                const anew = fresh.current;
                fresh.current = false;
                actions
                    .readConnectionsAction({
                        routerId,
                        protocol: protocol || null,
                        src,
                        dst,
                        client,
                        offset,
                        fresh: anew
                    })
                    .then((answer) => {
                        if (turn !== asking.current) return;
                        if (answer.error !== undefined) setError(answer.error);
                        else {
                            setError(null);
                            setPage(answer.page);
                        }
                    })
                    .catch(() => turn === asking.current && setError(t("errors.generic")))
                    .finally(() => turn === asking.current && setLoading(false));
            },
            offset === 0 && again === 0 ? 300 : 0
        );
        return () => clearTimeout(timer);
    }, [open, routerId, protocol, src, dst, client, offset, again, badAddress, t]);

    function filter<T>(set: (value: T) => void) {
        return (value: T) => {
            setOffset(0);
            set(value);
        };
    }

    async function end(id: string, label: string) {
        const yes = await confirm({
            title: t("ipServices.connections.endTitle"),
            description: t("ipServices.connections.endBody", { connection: label }),
            confirmLabel: t("ipServices.connections.end"),
            danger: true
        });
        if (!yes) return;
        setEnding(id);
        const answer = await actions
            .killConnectionAction({ routerId, id })
            .catch(() => ({ error: t("errors.generic") }));
        setEnding(null);
        if (answer.error !== undefined) await confirm({ title: answer.error, alert: true });
        setAgain((now) => now + 1);
    }

    return (
        <ui.Card>
            <ui.CardHeader className="flex min-w-0 flex-row flex-wrap items-center gap-2">
                <Activity className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <ui.CardTitle className="min-w-0 flex-1 truncate">
                    {t("ipServices.connections.title")}
                </ui.CardTitle>
                {open ? (
                    <ui.Button
                        size="sm"
                        variant="outline"
                        aria-label={t("refresh")}
                        aria-disabled={loading}
                        onClick={() => {
                            if (loading) return;
                            fresh.current = true;
                            setAgain((now) => now + 1);
                        }}
                    >
                        <RefreshCw className="size-4" aria-hidden />
                    </ui.Button>
                ) : null}
                <ui.Button size="sm" variant="outline" onClick={() => setOpen((now) => !now)}>
                    {open ? t("ipServices.connections.hide") : t("ipServices.connections.show")}
                </ui.Button>
            </ui.CardHeader>
            <ui.CardBody className="flex min-w-0 flex-col gap-3">
                <p className="min-w-0 text-sm text-muted-foreground">
                    {t("ipServices.connections.intro")}
                </p>
                {open ? (
                    <>
                        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                            <ui.Select
                                aria-label={t("ipServices.connections.protocol")}
                                value={protocol}
                                onValueChange={filter((value: string) =>
                                    setProtocol(
                                        CONNECTION_PROTOCOLS.find((one) => one === value) ?? ""
                                    )
                                )}
                                options={[
                                    { value: "", label: t("ipServices.connections.anyProtocol") },
                                    ...CONNECTION_PROTOCOLS.map((one) => ({
                                        value: one,
                                        label: t(`ipServices.connections.protocols.${one}`)
                                    }))
                                ]}
                            />
                            <ui.Input
                                aria-label={t("ipServices.connections.client")}
                                placeholder={t("ipServices.connections.client")}
                                value={client}
                                onChange={(event) => filter(setClient)(event.target.value)}
                            />
                            <ui.Input
                                aria-label={t("ipServices.connections.src")}
                                placeholder={t("ipServices.connections.src")}
                                className="font-mono"
                                value={src}
                                onChange={(event) => filter(setSrc)(event.target.value)}
                            />
                            <ui.Input
                                aria-label={t("ipServices.connections.dst")}
                                placeholder={t("ipServices.connections.dst")}
                                className="font-mono"
                                value={dst}
                                onChange={(event) => filter(setDst)(event.target.value)}
                            />
                        </div>
                        {badAddress ? (
                            <p role="alert" className="text-xs text-danger">
                                {t("ipServices.fieldErrors.badAddress")}
                            </p>
                        ) : null}
                        <ReadFailure error={error} onRetry={() => setAgain((now) => now + 1)} />
                        {page === null ? (
                            error ? null : (
                                <ui.Skeleton className="h-32 w-full" />
                            )
                        ) : (
                            <>
                                <p className="text-xs text-muted-foreground">
                                    {t("ipServices.connections.totals", {
                                        all: page.totals.all,
                                        tcp: page.totals.tcp,
                                        udp: page.totals.udp,
                                        other: page.totals.other,
                                        matching: page.matching
                                    })}
                                    {page.totals.cut ? ` ${t("ipServices.connections.cut")}` : ""}
                                </p>
                                {page.rows.length === 0 ? (
                                    <p className="text-sm text-muted-foreground">
                                        {t("ipServices.connections.empty")}
                                    </p>
                                ) : (
                                    <ul
                                        className={`flex min-w-0 flex-col divide-y divide-border ${loading ? "opacity-60" : ""}`}
                                    >
                                        {page.rows.map((row) => {
                                            const from = `${row.src.ip}${row.src.port ? `:${row.src.port}` : ""}`;
                                            const to = `${row.dst.ip}${row.dst.port ? `:${row.dst.port}` : ""}`;
                                            return (
                                                <li
                                                    key={row.id}
                                                    className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5"
                                                >
                                                    <span className="w-12 shrink-0 font-mono text-xs uppercase text-muted-foreground">
                                                        {row.protocol}
                                                    </span>
                                                    <div className="min-w-0 flex-1 basis-64">
                                                        <p
                                                            className="truncate text-sm"
                                                            title={row.clientName || row.src.ip}
                                                        >
                                                            {row.clientName || row.src.ip}
                                                        </p>
                                                        <p
                                                            className="truncate font-mono text-xs text-muted-foreground"
                                                            title={`${from} -> ${to}`}
                                                        >
                                                            {from} {"->"} {to}
                                                        </p>
                                                    </div>
                                                    <span className="shrink-0 text-xs text-muted-foreground">
                                                        {formatBytes(row.bytes)}
                                                        {row.state ? ` - ${row.state}` : ""}
                                                    </span>
                                                    <ui.Button
                                                        size="sm"
                                                        variant="ghost"
                                                        aria-label={t("ipServices.connections.end")}
                                                        aria-disabled={ending === row.id}
                                                        onClick={() =>
                                                            ending === null &&
                                                            void end(row.id, `${from} -> ${to}`)
                                                        }
                                                    >
                                                        {ending === row.id ? (
                                                            <Loader2
                                                                className="size-4 animate-spin"
                                                                aria-hidden
                                                            />
                                                        ) : (
                                                            <X className="size-4" aria-hidden />
                                                        )}
                                                    </ui.Button>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                )}
                                <div className="flex min-w-0 items-center justify-between gap-2">
                                    <ui.Button
                                        size="sm"
                                        variant="outline"
                                        aria-disabled={offset === 0 || loading}
                                        onClick={() =>
                                            offset > 0 &&
                                            setOffset(Math.max(0, offset - CONNECTION_PAGE))
                                        }
                                    >
                                        {t("ipServices.connections.previous")}
                                    </ui.Button>
                                    <ui.Button
                                        size="sm"
                                        variant="outline"
                                        aria-disabled={!page.hasMore || loading}
                                        onClick={() =>
                                            page.hasMore && setOffset(offset + CONNECTION_PAGE)
                                        }
                                    >
                                        {t("ipServices.connections.next")}
                                    </ui.Button>
                                </div>
                            </>
                        )}
                    </>
                ) : null}
            </ui.CardBody>
            {confirmElement}
        </ui.Card>
    );
}
