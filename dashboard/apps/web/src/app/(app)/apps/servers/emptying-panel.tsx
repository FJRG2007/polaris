"use client";

/**
 * Emptying a server: choose where its services go, watch them leave one by one, and see
 * what could not and why.
 */

import { serverEmptying } from "./servers-polls";
import { Button, ProgressBar } from "@polaris/ui";
import { useConfirm } from "@/components/confirm-dialog";
import { ServerPicker } from "@/components/server-picker";
import { useCallback, useState, useTransition } from "react";
import { useLiveRead } from "@/components/use-live-resource";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { startEmptyingAction, stopEmptyingAction } from "./emptying-actions";

const IDLE_MS = 60_000;
const MOVING_MS = 5_000;

export function EmptyingPanel({ server, isLocal }: { server: string; isLocal: boolean }) {
    const t = useTranslations("servers");
    const [confirm, confirmDialog] = useConfirm();
    const [error, setError] = useState("");
    const [pending, startTransition] = useTransition();
    const [every, setEvery] = useState(IDLE_MS);
    const [to, setTo] = useState<{ id: string; name: string } | null>(null);
    const {
        data,
        error: loadError,
        refresh
    } = useLiveRead({
        load: useCallback(
            async (signal: AbortSignal) => {
                const answer = await serverEmptying(server, signal);
                setEvery(answer.view?.to ? MOVING_MS : IDLE_MS);
                return answer;
            },
            [server]
        ),
        cacheKey: `servers.emptying.${server}`,
        intervalMs: every
    });
    const view = data?.view ?? null;

    function act(run: () => Promise<{ error?: string }>) {
        setError("");
        startTransition(async () => {
            const result = await run().catch(() => ({ error: t("emptying.failed") }));
            if (result.error) setError(result.error);
            refresh();
        });
    }

    async function start(target: { id: string; name: string }) {
        if (!view) return;
        if ((target.id || "local") === server) {
            setError(t("emptying.refused.same-server"));
            return;
        }
        const agreed = await confirm({
            title: t("emptying.confirmTitle", { count: view.left, server: target.name }),
            description: t("emptying.confirmBody"),
            confirmLabel: t("emptying.start")
        });
        if (agreed) act(() => startEmptyingAction(server, target.id || "local"));
    }

    const failed =
        error || data?.error || (loadError && !view ? t("emptying.loadFailed") : "");
    const active = view?.to ?? null;
    const target = active ? active.name || t("emptying.thisServer") : "";
    // What stays is not on its way anywhere, so it does not hold the bar back.
    const going = view ? view.left - view.stays.length : 0;
    const total = view ? view.moved + going : 0;

    return (
        <section className="flex flex-col gap-3">
            <div className="flex min-w-0 flex-col gap-1">
                <h3 className="text-sm font-medium">{t("emptying.title")}</h3>
                <p className="text-xs text-muted-foreground">{t("emptying.hint")}</p>
            </div>

            {!view && !failed ? (
                <div className="h-9 w-full animate-pulse rounded-md bg-muted" aria-busy="true" />
            ) : null}

            {view && !active && view.left > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                    <div className="min-w-0 flex-1 basis-56">
                        <ServerPicker
                            value={to?.id ?? null}
                            selectedLabel={to?.name ?? ""}
                            onValueChange={(id, picked) =>
                                setTo({ id, name: picked?.name ?? t("emptying.thisServer") })
                            }
                            includeLocal={!isLocal}
                            aria-label={t("emptying.to")}
                        />
                    </div>
                    <Button
                        variant="secondary"
                        disabled={!to || pending}
                        onClick={() => to && void start(to)}
                    >
                        {t("emptying.start")}
                    </Button>
                </div>
            ) : null}
            {view && !active && view.left === 0 ? (
                <p className="text-sm text-muted-foreground">{t("emptying.nothing")}</p>
            ) : null}

            {view && active ? (
                <div className="flex flex-col gap-2 text-sm" aria-live="polite">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                        <span className="min-w-0 break-words">
                            {view.moving
                                ? t("emptying.moving", { service: view.moving, server: target })
                                : going > 0
                                  ? t("emptying.next", { server: target })
                                  : view.left > 0
                                    ? t("emptying.rest")
                                    : t("emptying.empty")}
                        </span>
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                            {t("emptying.progress", { done: view.moved, total })}
                        </span>
                    </div>
                    {going > 0 ? (
                        <ProgressBar
                            value={total > 0 ? Math.floor((view.moved / total) * 100) : null}
                            aria-label={t("emptying.title")}
                        />
                    ) : null}
                    <div className="flex flex-wrap gap-2">
                        {view.stays.length > 0 ? (
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={pending}
                                onClick={() => act(() => startEmptyingAction(server, active.machine))}
                            >
                                {t("emptying.again")}
                            </Button>
                        ) : null}
                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={pending}
                            onClick={() => act(() => stopEmptyingAction(server))}
                        >
                            {t(going > 0 ? "emptying.stop" : "emptying.close")}
                        </Button>
                    </div>
                </div>
            ) : null}

            {view && view.stays.length > 0 ? (
                <ul className="flex flex-col divide-y divide-border text-sm">
                    {view.stays.map((one) => (
                        <li key={one.id} className="flex flex-col gap-0.5 py-1.5">
                            <span className="break-words">{one.name}</span>
                            <span className="break-words text-xs text-muted-foreground">
                                {one.why}
                            </span>
                        </li>
                    ))}
                </ul>
            ) : null}
            {view && view.databases.length > 0 && (active || view.left > 0) ? (
                <p className="break-words text-xs text-muted-foreground">
                    {t("emptying.databases", { names: view.databases.join(", ") })}
                </p>
            ) : null}

            {failed ? <p className="text-sm text-danger">{failed}</p> : null}
            {confirmDialog}
        </section>
    );
}
