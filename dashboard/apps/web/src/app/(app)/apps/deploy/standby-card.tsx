"use client";

/**
 * The server that takes over when the service's own stops answering: which one, and
 * whether it could do it right now.
 */

import { Switch } from "@polaris/ui";
import * as polls from "./deploy-polls";
import type { ProjectApp } from "./deploy-view";
import { setStandbyAction } from "./server-move-actions";
import { ServerPicker } from "@/components/server-picker";
import { CardSkeleton, SettingsCard } from "./settings-kit";
import { useCallback, useState, useTransition } from "react";
import { useLiveRead } from "@/components/use-live-resource";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";

const EVERY_MS = 15_000;

type Reply = Awaited<ReturnType<typeof setStandbyAction>>;

export function StandbyCard({ app, canConfigure }: { app: ProjectApp; canConfigure: boolean }) {
    const t = useTranslations("deployService");
    const locale = useLocale();
    const { data, refresh } = useLiveRead({
        load: useCallback((signal: AbortSignal) => polls.serverMove(app.id, signal), [app.id]),
        cacheKey: `deploy.standby.${app.id}`,
        intervalMs: EVERY_MS
    });
    const [choosing, setChoosing] = useState(false);
    const [error, setError] = useState("");
    const [pending, startTransition] = useTransition();
    const view = data?.standby;

    if (!view)
        return data ? null : (
            <CardSkeleton entry="standby" title={t("standby.title")} rows={1} />
        );

    // One that already runs on several servers waits for nothing.
    if ((data.servers?.servers.length ?? 0) > 1) return null;

    const on = view.serverId !== null || choosing;
    const server = view.serverName || t("server.move.thisServer");
    const status = view.problem
        ? t(`standby.problem.${view.problem}`)
        : view.state === "ready" || view.state === "down" || view.state === "preparing"
          ? t(`standby.${view.state}`, { server })
          : null;

    function choose(serverId: string | null) {
        setError("");
        startTransition(async () => {
            const result = await setStandbyAction(app.id, serverId).catch(
                (): Reply => ({ error: t("standby.failed") })
            );
            if (result.refused) setError(t(`standby.problem.${result.refused}`));
            else if (result.error) setError(result.error);
            else setChoosing(false);
            refresh();
        });
    }

    return (
        <SettingsCard
            entry="standby"
            title={t("standby.title")}
            description={t("standby.short")}
            learnMore={t("standby.hint")}
            actions={
                <Switch
                    checked={on}
                    disabled={!canConfigure || pending || (!on && view.refusal !== null)}
                    onChange={(next) => {
                        if (view.serverId !== null) choose(null);
                        else setChoosing(next);
                    }}
                    aria-label={t("standby.title")}
                />
            }
        >
            <div className="flex min-w-0 flex-col gap-3 text-sm">
                {!on && view.refusal ? (
                    <p className="text-xs text-muted-foreground">
                        {t(`standby.problem.${view.refusal}`)}
                    </p>
                ) : null}
                {on ? (
                    <ServerPicker
                        value={view.serverId}
                        selectedLabel={view.serverId === null ? undefined : server}
                        onValueChange={(id) => choose(id || "local")}
                        environmentId={app.environmentId}
                        includeLocal
                        disabled={!canConfigure || pending}
                        aria-label={t("standby.title")}
                    />
                ) : null}
                {status ? (
                    <p
                        aria-live="polite"
                        className={
                            view.problem || view.state === "down"
                                ? "text-danger-ink"
                                : "text-muted-foreground"
                        }
                    >
                        {status}
                    </p>
                ) : null}
                {view.byHand.length > 0 ? (
                    <p className="break-words text-xs text-muted-foreground">
                        {t("standby.byHand", { names: view.byHand.join(", ") })}
                    </p>
                ) : null}
                {view.tookOver ? (
                    <p className="text-xs text-muted-foreground">
                        {t("standby.tookOver", {
                            from: view.tookOver.from || t("server.move.thisServer"),
                            when: new Date(view.tookOver.at).toLocaleString(locale)
                        })}
                    </p>
                ) : null}
                {error ? (
                    <p role="alert" className="text-danger-ink">
                        {error}
                    </p>
                ) : null}
            </div>
        </SettingsCard>
    );
}
