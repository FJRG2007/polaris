"use client";

/**
 * Which server a service runs on, and moving it to another while it keeps running:
 * how far the copy is, the records somebody has to change themselves, and what went
 * wrong when it did not work.
 */

import * as polls from "./deploy-polls";
import { PATH_PORTS } from "@/lib/private-paths/ports";
import { formatBytes } from "@polaris/core";
import type { ProjectApp } from "./deploy-view";
import { MoveForecastNote } from "./move-forecast";
import { SaveBar, SettingsCard } from "./settings-kit";
import { useConfirm } from "@/components/confirm-dialog";
import { ServerPicker } from "@/components/server-picker";
import type { MoveRefusal } from "@/lib/server-moves/plan";
import { useLiveRead } from "@/components/use-live-resource";
import type { ServerMoveView } from "@/lib/server-moves/service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, DnsRecordTable, ProgressBar } from "@polaris/ui";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import {
    finishServerMoveAction,
    startOnServerAction,
    startServerMoveAction,
    type MoveReply
} from "./server-move-actions";

const WORKING_MS = 3_000;
const SETTLING_MS = 30_000;

/** Refusals somebody can go past by giving up the old copy and its files. */
const WITHOUT_FILES: readonly MoveRefusal[] = ["swarm", "compose-file", "old-server-away"];

export function isWorking(move: ServerMoveView | null): boolean {
    return move !== null && !["settling", "finished", "failed"].includes(move.state);
}

export function MoveStatus({
    move,
    onFinish,
    pending
}: {
    move: ServerMoveView;
    /** Absent where nothing is waited for: a database has no addresses to change. */
    onFinish?: () => void;
    pending: boolean;
}) {
    const t = useTranslations("deployService");
    const from = move.from || t("server.move.thisServer");
    const to = move.to || t("server.move.thisServer");
    const { copiedBytes, totalBytes, problem } = move;

    if (move.state === "failed") {
        if (!problem) return null;
        return (
            <div role="alert" className="flex flex-col gap-1 text-sm">
                <p className="font-medium text-danger">{t("server.move.failed", { to })}</p>
                <p className="break-words">
                    {t(`server.move.problem.${problem.code}`, {
                        detail: problem.detail ?? "-",
                        needed: formatBytes(problem.neededBytes ?? 0),
                        free: formatBytes(problem.freeBytes ?? 0)
                    })}
                </p>
                <p className="text-muted-foreground">
                    {t(problem.notRestarted ? "server.move.notRestarted" : "server.move.stillHere", {
                        from
                    })}
                </p>
            </div>
        );
    }
    if (move.state === "finished") return null;
    if (move.state === "settling") {
        return (
            <div className="flex flex-col gap-3 text-sm">
                <p>{t("server.move.settling", { from, to })}</p>
                {move.manual.length > 0 ? (
                    <>
                        <p>{t("server.move.changeRecords")}</p>
                        <DnsRecordTable
                            records={move.manual.map(({ hostname, to: value }) => ({
                                type: "A",
                                name: hostname,
                                value: value ?? "-",
                                status: "waiting" as const
                            }))}
                        />
                    </>
                ) : null}
                {move.replaced.length > 0 ? (
                    <p className="break-words text-muted-foreground">
                        {t("server.move.replaced", { names: move.replaced.join(", ") })}
                    </p>
                ) : null}
                {onFinish ? (
                    <div>
                        <Button variant="secondary" size="sm" disabled={pending} onClick={onFinish}>
                            {t("server.move.finishNow")}
                        </Button>
                    </div>
                ) : null}
            </div>
        );
    }
    const copying = move.state === "copying";
    const known = copying && copiedBytes !== null && totalBytes !== null && totalBytes > 0;
    const step =
        move.state === "rolling-back"
            ? "server.move.undoing"
            : move.stopped
              ? move.holds
                  ? "server.move.lastFilesHeld"
                  : "server.move.lastFiles"
              : copying
                ? "server.move.copying"
                : move.state === "releasing"
                  ? "server.move.starting"
                  : "server.move.preparing";
    return (
        <div className="flex flex-col gap-2 text-sm" aria-live="polite">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="min-w-0 break-words">{t(step, { from, to })}</span>
                {known ? (
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                        {t("server.move.progress", {
                            done: formatBytes(copiedBytes),
                            total: formatBytes(totalBytes)
                        })}
                    </span>
                ) : null}
            </div>
            <ProgressBar
                value={known ? Math.min(99, Math.floor((copiedBytes / totalBytes) * 100)) : null}
                aria-label={t(step, { from, to })}
            />
            {known && !move.holds ? (
                <p className="text-xs text-muted-foreground">
                    {t("server.move.willPause", { from, to, ports: PATH_PORTS })}
                </p>
            ) : null}
        </div>
    );
}

const SERVER_CARD = "service-server";

export function ServerSection({ app, onChanged }: { app: ProjectApp; onChanged: () => void }) {
    const t = useTranslations("deployService");
    const [confirm, confirmDialog] = useConfirm();
    const [serverId, setServerId] = useState(app.serverId);
    const [serverName, setServerName] = useState(app.serverName);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const [every, setEvery] = useState(SETTLING_MS);
    const { data, refresh } = useLiveRead({
        load: useCallback((signal: AbortSignal) => polls.serverMove(app.id, signal), [app.id]),
        cacheKey: `deploy.server-move.${app.id}`,
        intervalMs: every
    });
    const move = data?.move ?? null;
    const working = isWorking(move);

    useEffect(() => setEvery(working ? WORKING_MS : SETTLING_MS), [working]);
    // The service changed servers while this was open: the rest of the page reads
    // where it runs from the project.
    const state = move?.state;
    const before = useRef(state);
    useEffect(() => {
        if (before.current && before.current !== state && (state === "settling" || state === "finished"))
            onChanged();
        before.current = state;
    }, [state, onChanged]);
    useEffect(() => {
        setServerId(app.serverId);
        setServerName(app.serverName);
    }, [app.serverId, app.serverName]);

    // "Move to another server" on the service's menu opens the settings here.
    useEffect(() => {
        const url = new URL(window.location.href);
        if (url.searchParams.get("at") !== "server") return;
        url.searchParams.delete("at");
        window.history.replaceState(null, "", url);
        document.getElementById(SERVER_CARD)?.scrollIntoView?.({ block: "start" });
    }, []);

    const changed = serverId !== app.serverId;
    const target = serverName || t("server.fallback");

    function act(run: () => Promise<MoveReply>) {
        setError(null);
        startTransition(async () => {
            const result = await run().catch((): MoveReply => ({ error: t("server.move.failedStart") }));
            const { refused } = result;
            if (refused && WITHOUT_FILES.includes(refused)) {
                const agreed = await confirm({
                    title: t("server.move.withoutTitle", { to: target }),
                    description: `${t(`server.move.problem.${refused}`, { detail: "-", needed: "-", free: "-" })} ${t("server.move.withoutBody")}`,
                    confirmLabel: t("server.move.withoutConfirm"),
                    danger: true
                });
                if (agreed) act(() => startOnServerAction(app.id, serverId));
                return;
            }
            if (refused)
                setError(
                    t(`server.move.problem.${refused}`, {
                        detail: result.detail ?? "-",
                        needed: "-",
                        free: "-"
                    })
                );
            else if (result.error) setError(result.error);
            else onChanged();
            refresh();
        });
    }

    async function finish(current: ServerMoveView) {
        const names = [...current.manual.map((name) => name.hostname), ...current.replaced];
        const agreed =
            names.length === 0 ||
            (await confirm({
                title: t("server.move.finishTitle"),
                description: t("server.move.finishBody", { names: names.join(", ") }),
                confirmLabel: t("server.move.finishNow"),
                danger: true
            }));
        if (agreed) act(() => finishServerMoveAction(app.id));
    }

    return (
        <SettingsCard
            id={SERVER_CARD}
            entry="server"
            title={t("server.label")}
            description={t("kit.serverShort")}
            learnMore={t("server.hint")}
            footer={
                <SaveBar
                    dirty={changed && !working}
                    pending={pending}
                    justSaved={false}
                    error={error}
                    label={changed ? t("server.moveTo", { server: target }) : t("kit.move")}
                    onSave={() => act(() => startServerMoveAction(app.id, serverId))}
                    onDiscard={() => setServerId(app.serverId)}
                />
            }
        >
            <div className="flex min-w-0 flex-col gap-4">
                <ServerPicker
                    value={serverId}
                    selectedLabel={serverName}
                    onValueChange={(id, server) => {
                        setServerId(id);
                        setServerName(server?.name ?? "");
                    }}
                    environmentId={app.environmentId}
                    includeLocal
                    aria-label={t("server.label")}
                />
                {changed && !working && !error ? (
                    <MoveForecastNote kind="service" id={app.id} serverId={serverId} to={target} />
                ) : null}
                {move ? (
                    <MoveStatus
                        move={move}
                        pending={pending}
                        onFinish={() => void finish(move)}
                    />
                ) : null}
            </div>
            {confirmDialog}
        </SettingsCard>
    );
}
