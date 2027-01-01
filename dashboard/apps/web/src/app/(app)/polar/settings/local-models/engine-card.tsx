"use client";

/**
 * A server's llama.cpp: the build it runs, a newer one when there is one, what
 * last changed, how it updates, and a one-press measurement of each loaded model.
 */

import { formatBytes } from "@polaris/core";
import { Gauge, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { EngineStatusView, EngineStep } from "./engine-actions";
import { engineStatusAction, engineStepAction } from "./engine-actions";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { Button, cn, SegmentedControl, settingType, Skeleton } from "@polaris/ui";

export function EngineCard({ serverId }: { serverId: string }) {
    const t = useTranslations("polar");
    const locale = useLocale();
    const [view, setView] = useState<EngineStatusView | null | "failed" | undefined>(undefined);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const read = useCallback(async () => {
        const next = await engineStatusAction(serverId).catch(() => "failed" as const);
        setView(next);
    }, [serverId]);
    useEffect(() => {
        setView(undefined);
        void read();
    }, [read]);

    const run = async (step: EngineStep, key: string) => {
        setBusy(key);
        setError(null);
        const result = await engineStepAction(serverId, step).catch(() => ({
            error: t("localEngine.failed.step")
        }));
        setError(result.error ?? null);
        await read();
        setBusy(null);
    };

    if (view === undefined) return <Skeleton className="h-24 w-full" aria-hidden />;
    // No model server on this machine: there is no engine to show.
    if (view === null) return null;
    if (view === "failed")
        return (
            <p className={settingType.hint}>
                {t("localEngine.unread")}{" "}
                <Button size="sm" variant="ghost" onClick={() => void read()}>
                    {t("localEngine.again")}
                </Button>
            </p>
        );
    const changed =
        view.change && view.changedAt
            ? t(`localEngine.change.${view.change}`, {
                  date: new Date(view.changedAt).toLocaleDateString(locale, {
                      dateStyle: "medium"
                  })
              })
            : null;
    return (
        <section
            aria-label={t("localEngine.title")}
            className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3"
        >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <div className="min-w-0 flex-[1_1_14rem]">
                    <h3 className={`font-medium ${settingType.body}`}>{t("localEngine.title")}</h3>
                    <p className={cn(settingType.hint, "break-words")}>
                        {t("localEngine.inUse", { build: view.current })}
                        {" · "}
                        {view.newest
                            ? t("localEngine.newer", { build: view.newest })
                            : t("localEngine.latest")}
                    </p>
                    {changed ? <p className={settingType.hint}>{changed}</p> : null}
                </div>
                {view.newest && view.policy === "ask" ? (
                    <Button
                        size="sm"
                        disabled={busy !== null}
                        onClick={() => void run({ kind: "update" }, "update")}
                    >
                        {t("localEngine.update")}
                    </Button>
                ) : null}
                <Button
                    size="sm"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => void run({ kind: "check" }, "check")}
                >
                    <RefreshCw
                        className={cn("size-4", busy === "check" && "animate-spin")}
                        aria-hidden
                    />
                    {t("localEngine.check")}
                </Button>
            </div>
            <SegmentedControl
                size="sm"
                className="max-w-full"
                aria-label={t("localEngine.policy.label")}
                value={view.policy}
                onValueChange={(policy) => void run({ kind: "policy", policy }, "policy")}
                options={(["auto", "ask", "pin"] as const).map((value) => ({
                    value,
                    label: t(`localEngine.policy.${value}`),
                    disabled: busy !== null
                }))}
            />
            <p className={settingType.hint}>{t(`localEngine.hint.${view.policy}`)}</p>
            {view.ollama ? (
                <div className="flex min-w-0 flex-col gap-2 border-t border-border pt-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <div className="min-w-0 flex-[1_1_14rem]">
                            <h3 className={`font-medium ${settingType.body}`}>Ollama</h3>
                            <p className={cn(settingType.hint, "break-words")}>
                                {t("localEngine.ollama.inUse", { version: view.ollama.current })}
                                {" · "}
                                {view.ollama.newest
                                    ? t("localEngine.newer", { build: view.ollama.newest })
                                    : t("localEngine.latest")}
                            </p>
                            {view.ollama.change === "rolled_back" ? (
                                <p className={settingType.hint}>{t("localEngine.ollama.undone")}</p>
                            ) : null}
                        </div>
                        {view.ollama.newest ? (
                            <Button
                                size="sm"
                                disabled={busy !== null}
                                onClick={() => void run({ kind: "ollama-update" }, "ollama")}
                            >
                                {t("localEngine.update")}
                            </Button>
                        ) : null}
                    </div>
                    <SegmentedControl
                        size="sm"
                        className="max-w-full"
                        aria-label={t("localEngine.ollama.updates")}
                        value={view.ollama.policy}
                        onValueChange={(policy) =>
                            void run({ kind: "ollama-policy", policy }, "policy")
                        }
                        options={(["auto", "ask", "pin"] as const).map((value) => ({
                            value,
                            label: t(`localEngine.policy.${value}`),
                            disabled: busy !== null
                        }))}
                    />
                    <p className={settingType.hint}>{t("localEngine.ollama.restarts")}</p>
                </div>
            ) : null}
            {view.loaded.length > 0 ? (
                <ul className="flex min-w-0 flex-col divide-y divide-border">
                    {view.loaded.map((tag) => {
                        const last = view.measured.find((entry) => entry.tag === tag);
                        return (
                            <li key={tag} className="flex min-w-0 flex-wrap items-center gap-2 py-2">
                                <span
                                    className={`min-w-0 flex-[1_1_14rem] truncate ${settingType.body}`}
                                    title={tag}
                                >
                                    {tag}
                                </span>
                                <span className={cn(settingType.hint, "tabular-nums")}>
                                    {last
                                        ? t("localEngine.measured", {
                                              speed: last.tokensPerSecond.toLocaleString(locale),
                                              wait: (last.ttftMs / 1000).toLocaleString(locale, {
                                                  maximumFractionDigits: 1
                                              }),
                                              build: last.build
                                          })
                                        : t("localEngine.unmeasured")}
                                    {last?.memoryBytes
                                        ? ` - ${t("localEngine.memory", { size: formatBytes(last.memoryBytes) })}`
                                        : ""}
                                </span>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={busy !== null}
                                    onClick={() => void run({ kind: "measure", tag }, tag)}
                                >
                                    <Gauge className="size-4" aria-hidden />
                                    {busy === tag
                                        ? t("localEngine.measuring")
                                        : t("localEngine.measure")}
                                </Button>
                            </li>
                        );
                    })}
                </ul>
            ) : null}
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
        </section>
    );
}
