"use client";

/**
 * Traceroute from the router. One request returns the finished table; its
 * bounds (probes x hops x timeout) are checked by the shared schema before the
 * router is asked, and the screen says so when a combination is too long.
 */

import { useId, useState } from "react";
import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { Loader2, Play } from "lucide-react";
import type { TraceHop } from "@/lib/router/tools/parse";
import type { ProbeSources } from "@/lib/router/tools/service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { AUTO, Field, SourceField, TargetField, sourceOf, targetProblem } from "./probe-fields";
import {
    tracerouteSchema,
    traceHopsLimit,
    TRACE_COUNT,
    TRACE_HOPS,
    TRACE_TIMEOUT_MS
} from "@/lib/router/tools/shapes";

const MOST_HOPS = traceHopsLimit(TRACE_COUNT.fallback, TRACE_TIMEOUT_MS.fallback);

export function TracePanel({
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
    const [hops, setHops] = useState(String(TRACE_HOPS.fallback));
    const [source, setSource] = useState(AUTO);
    const [rows, setRows] = useState<TraceHop[] | null>(null);
    const [running, setRunning] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const hopsId = useId();

    const request = {
        routerId,
        target: target.trim(),
        count: TRACE_COUNT.fallback,
        maxHops: Number(hops),
        timeoutMs: TRACE_TIMEOUT_MS.fallback,
        source: sourceOf(source)
    };
    const checked = tracerouteSchema.safeParse(request);
    const hopsBad =
        !Number.isInteger(request.maxHops) ||
        request.maxHops < TRACE_HOPS.min ||
        request.maxHops > MOST_HOPS;
    const blocked = target.trim() === "" || targetProblem(target) || !checked.success;

    async function run() {
        if (blocked || running) return;
        setRunning(true);
        setError(null);
        try {
            const answer = await actions.tracerouteAction(request);
            if (answer.error !== undefined) setError(answer.error);
            else setRows(answer.hops);
        } catch {
            setError(t("errors.generic"));
        } finally {
            setRunning(false);
        }
    }

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 flex-wrap items-end gap-2">
                <TargetField value={target} onChange={setTarget} onSubmit={run} />
                <Field label={t("tools.maxHops")} htmlFor={hopsId} className="w-24">
                    <ui.Input
                        id={hopsId}
                        type="number"
                        min={TRACE_HOPS.min}
                        max={MOST_HOPS}
                        value={hops}
                        onChange={(event) => setHops(event.target.value)}
                        aria-invalid={hopsBad}
                    />
                </Field>
                <SourceField
                    value={source}
                    onChange={setSource}
                    interfaces={interfaces}
                    addresses={addresses}
                />
                <ui.Button onClick={run} disabled={blocked || running}>
                    {running ? (
                        <Loader2 className="size-4 animate-spin" aria-hidden />
                    ) : (
                        <Play className="size-4" aria-hidden />
                    )}
                    {running ? t("tools.running") : t("tools.run")}
                </ui.Button>
            </div>
            {hopsBad ? (
                <p role="alert" className="text-sm text-danger">
                    {t("tools.errors.badHops", { max: MOST_HOPS })}
                </p>
            ) : null}
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            {rows === null ? (
                <p className="text-sm text-muted-foreground">{t("tools.trace.empty")}</p>
            ) : rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("tools.trace.none")}</p>
            ) : (
                <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-sm">
                        <thead className="text-xs text-muted-foreground">
                            <tr>
                                {(
                                    [
                                        "hop",
                                        "address",
                                        "loss",
                                        "last",
                                        "avg",
                                        "best",
                                        "worst"
                                    ] as const
                                ).map((key) => (
                                    <th key={key} className="px-3 py-2 text-start">
                                        {t(`tools.trace.${key}`)}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((one) => (
                                <tr key={one.hop} className="border-t border-border">
                                    <td className="px-3 py-1.5 tabular-nums">{one.hop}</td>
                                    <td
                                        className="max-w-56 truncate px-3 py-1.5"
                                        title={one.address}
                                    >
                                        {one.address || t("tools.noAnswer")}
                                    </td>
                                    <td className="px-3 py-1.5 tabular-nums">
                                        {one.lossPercent === null ? "" : `${one.lossPercent}%`}
                                    </td>
                                    {[one.lastMs, one.avgMs, one.bestMs, one.worstMs].map(
                                        (ms, index) => (
                                            <td key={index} className="px-3 py-1.5 tabular-nums">
                                                {ms === null ? "" : t("tools.ms", { value: ms })}
                                            </td>
                                        )
                                    )}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
