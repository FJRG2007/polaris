"use client";

/**
 * Ping from the router. One probe is asked at a time and its row is added as it
 * comes back, so the table fills while it runs and Stop ends it between probes.
 * The count is capped by the shared schema, and each probe is its own bounded
 * request, so no run outlasts the router's own limits.
 */

import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { useEffect, useRef, useState } from "react";
import { Loader2, Play, Square } from "lucide-react";
import { PING_COUNT } from "@/lib/router/tools/shapes";
import type { ProbeSources } from "@/lib/router/tools/service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { summarizeReplies, type PingReply } from "@/lib/router/tools/parse";
import { AUTO, Field, SourceField, TargetField, sourceOf, targetProblem } from "./probe-fields";

export function PingPanel({
    routerId,
    interfaces,
    addresses
}: {
    routerId: string;
    interfaces: ProbeSources["interfaces"];
    addresses: ProbeSources["addresses"];
}) {
    const t = useTranslations("router");
    const [target, setTarget] = useState("");
    const [count, setCount] = useState(String(PING_COUNT.fallback));
    const [source, setSource] = useState(AUTO);
    const [replies, setReplies] = useState<PingReply[]>([]);
    const [running, setRunning] = useState(false);
    const [error, setError] = useState<string | null>(null);
    /** Which run is current: Stop and a newer run both retire the one in flight. */
    const current = useRef(0);
    useEffect(
        () => () => {
            current.current += 1;
        },
        []
    );

    const wanted = Number(count);
    const countBad =
        !Number.isInteger(wanted) || wanted < PING_COUNT.min || wanted > PING_COUNT.max;
    const blocked = target.trim() === "" || targetProblem(target) || countBad;

    async function run() {
        if (blocked || running) return;
        const mine = ++current.current;
        setRunning(true);
        setError(null);
        setReplies([]);
        for (let seq = 0; seq < wanted && current.current === mine; seq++) {
            let answer: Awaited<ReturnType<typeof actions.pingAction>>;
            try {
                answer = await actions.pingAction({
                    routerId,
                    target: target.trim(),
                    count: 1,
                    source: sourceOf(source)
                });
            } catch {
                if (current.current === mine) setError(t("errors.generic"));
                break;
            }
            if (current.current !== mine) return;
            if (answer.error !== undefined) {
                setError(answer.error);
                break;
            }
            const first = answer.result.replies[0];
            setReplies((now) => [
                ...now,
                {
                    ...(first ?? {
                        host: "",
                        ttl: null,
                        size: null,
                        timeMs: null,
                        status: "timeout"
                    }),
                    seq
                }
            ]);
        }
        if (current.current === mine) setRunning(false);
    }

    const summary = summarizeReplies(replies);
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 flex-wrap items-end gap-2">
                <TargetField value={target} onChange={setTarget} onSubmit={run} />
                <Field label={t("tools.count")} className="w-24">
                    <ui.Input
                        type="number"
                        min={PING_COUNT.min}
                        max={PING_COUNT.max}
                        value={count}
                        onChange={(event) => setCount(event.target.value)}
                        aria-label={t("tools.count")}
                        aria-invalid={countBad}
                    />
                </Field>
                <SourceField
                    value={source}
                    onChange={setSource}
                    interfaces={interfaces}
                    addresses={addresses}
                />
                {running ? (
                    <ui.Button
                        variant="outline"
                        onClick={() => {
                            current.current += 1;
                            setRunning(false);
                        }}
                    >
                        <Square className="size-4" aria-hidden />
                        {t("tools.stop")}
                    </ui.Button>
                ) : (
                    <ui.Button onClick={run} disabled={blocked}>
                        <Play className="size-4" aria-hidden />
                        {t("tools.run")}
                    </ui.Button>
                )}
            </div>
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            {replies.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                    {running ? (
                        <Loader2 className="inline size-4 animate-spin" aria-hidden />
                    ) : (
                        t("tools.ping.empty")
                    )}
                </p>
            ) : (
                <>
                    <p className="min-w-0 text-sm">
                        {t("tools.ping.summary", {
                            received: summary.received,
                            sent: summary.sent,
                            loss: summary.lossPercent
                        })}
                        {summary.avgMs !== null
                            ? ` ${t("tools.ping.rtt", {
                                  min: summary.minMs ?? 0,
                                  avg: summary.avgMs,
                                  max: summary.maxMs ?? 0
                              })}`
                            : ""}
                    </p>
                    <div className="overflow-x-auto rounded-lg border border-border">
                        <table className="w-full text-start text-sm">
                            <thead className="text-xs text-muted-foreground">
                                <tr>
                                    <th className="px-3 py-2 text-start">{t("tools.ping.seq")}</th>
                                    <th className="px-3 py-2 text-start">{t("tools.ping.host")}</th>
                                    <th className="px-3 py-2 text-start">{t("tools.ping.time")}</th>
                                    <th className="px-3 py-2 text-start">{t("tools.ping.ttl")}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {replies.map((one) => (
                                    <tr key={one.seq} className="border-t border-border">
                                        <td className="px-3 py-1.5 tabular-nums">{one.seq + 1}</td>
                                        <td
                                            className="max-w-56 truncate px-3 py-1.5"
                                            title={one.host}
                                        >
                                            {one.host || target.trim()}
                                        </td>
                                        <td className="px-3 py-1.5 tabular-nums">
                                            {one.timeMs === null
                                                ? t("tools.noAnswer")
                                                : t("tools.ms", { value: one.timeMs })}
                                        </td>
                                        <td className="px-3 py-1.5 tabular-nums">
                                            {one.ttl ?? ""}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            )}
        </div>
    );
}
