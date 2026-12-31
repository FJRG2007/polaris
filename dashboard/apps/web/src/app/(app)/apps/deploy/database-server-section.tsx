"use client";

/**
 * Which server a database runs on, and moving it to another while whoever connects to it
 * waits a moment instead of being turned away.
 */

import { Button } from "@polaris/ui";
import * as polls from "./deploy-polls";
import { MoveForecastNote } from "./move-forecast";
import { MoveStatus, isWorking } from "./server-section";
import { ServerPicker } from "@/components/server-picker";
import { useLiveRead } from "@/components/use-live-resource";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { startDatabaseMoveAction, type MoveReply } from "./server-move-actions";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";

const WORKING_MS = 3_000;
const IDLE_MS = 30_000;

export function DatabaseServerSection({
    databaseId,
    server,
    manage,
    jump,
    onMoved
}: {
    databaseId: string;
    server: {
        /** "local" for the one Polaris runs on. */
        readonly id: string;
        readonly name: string;
        readonly environmentId: string;
        /** The port open to the outside, whose address is the server's. */
        readonly openPort: number | null;
        /** The version it can still go back to after an update. */
        readonly keptVersion: string | null;
    };
    manage: boolean;
    /** Opened from "Move to another server": brought into view. */
    jump?: boolean;
    onMoved: () => void;
}) {
    const t = useTranslations("deployService");
    const [to, setTo] = useState({ id: server.id, name: server.name });
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const [every, setEvery] = useState(IDLE_MS);
    const { data, refresh } = useLiveRead({
        load: useCallback(
            (signal: AbortSignal) => polls.databaseMove(databaseId, signal),
            [databaseId]
        ),
        cacheKey: `deploy.database-move.${databaseId}`,
        intervalMs: every
    });
    const move = data?.move ?? null;
    const working = isWorking(move) || move?.state === "settling";
    useEffect(() => setEvery(working ? WORKING_MS : IDLE_MS), [working]);
    useEffect(() => setTo({ id: server.id, name: server.name }), [server.id, server.name]);

    // It changed servers while this was open: the rest of the panel reads that again.
    const state = move?.state;
    const before = useRef(state);
    useEffect(() => {
        if (before.current && before.current !== state && state === "finished") onMoved();
        before.current = state;
    }, [state, onMoved]);

    const section = useRef<HTMLElement>(null);
    useEffect(() => {
        if (jump) section.current?.scrollIntoView?.({ block: "start" });
    }, [jump]);

    function start() {
        setError(null);
        startTransition(async () => {
            const result = await startDatabaseMoveAction(databaseId, to.id).catch(
                (): MoveReply => ({ error: t("server.move.failedStart") })
            );
            if (result.refused)
                setError(
                    t(`server.move.problem.${result.refused}`, {
                        detail: result.detail ?? "-",
                        needed: "-",
                        free: "-"
                    })
                );
            else if (result.error) setError(result.error);
            else onMoved();
            refresh();
        });
    }

    const changed = to.id !== server.id;
    const here = server.name || t("server.move.thisServer");
    const there = to.name || t("server.move.thisServer");

    return (
        <section ref={section} className="flex min-w-0 scroll-mt-4 flex-col gap-3">
            <div className="flex min-w-0 flex-col gap-0.5">
                <h3 className="text-sm font-medium">{t("server.label")}</h3>
                <p className="text-xs text-muted-foreground">{t("server.databaseHint")}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1 basis-56">
                    <ServerPicker
                        value={to.id}
                        selectedLabel={to.name}
                        onValueChange={(id, picked) =>
                            setTo({ id: id || "local", name: picked?.name ?? "" })
                        }
                        environmentId={server.environmentId}
                        includeLocal
                        disabled={!manage || working}
                        aria-label={t("server.label")}
                    />
                </div>
                {changed && !working ? (
                    <Button variant="secondary" disabled={!manage || pending} onClick={start}>
                        {t("server.moveTo", { server: there })}
                    </Button>
                ) : null}
            </div>
            {changed && !working && manage && !error ? (
                <MoveForecastNote kind="database" id={databaseId} serverId={to.id} to={there} />
            ) : null}
            {changed && !working && server.openPort !== null ? (
                <p className="text-xs text-muted-foreground">
                    {t("server.databasePort", { port: server.openPort, from: here, to: there })}
                </p>
            ) : null}
            {changed && !working && server.keptVersion ? (
                <p className="text-xs text-muted-foreground">
                    {t("server.databaseKept", { version: server.keptVersion })}
                </p>
            ) : null}
            {move ? <MoveStatus move={move} pending={pending} /> : null}
            {error ? (
                <p role="alert" className="break-words text-sm text-danger">
                    {error}
                </p>
            ) : null}
        </section>
    );
}
