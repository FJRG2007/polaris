"use client";

/**
 * Live rx/tx of one interface: one `monitor-traffic` reading every two seconds,
 * only while this panel is open and the tab is visible (`pollWhileVisible`). The
 * chart is the readings of this visit; the router's own stored graphing is
 * switched on from here, after a confirmation, when it is off.
 */

import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { Field } from "./probe-fields";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import type { ProbeSources } from "@/lib/router/tools/service";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { formatBps, type InterfaceTraffic } from "@/lib/router/tools/parse";

const EVERY_MS = 2000;
/** Readings kept: two minutes at one every two seconds. */
const KEEP = 60;

interface Sample {
    readonly t: number;
    readonly rx: number;
    readonly tx: number;
}

export function TrafficPanel({
    routerId,
    interfaces
}: {
    routerId: string;
    interfaces: ProbeSources["interfaces"];
}) {
    const t = useTranslations("router");
    const running = interfaces.filter((one) => one.running);
    const [picked, setPicked] = useState("");
    const name = picked || running[0]?.name || interfaces[0]?.name || "";
    const [samples, setSamples] = useState<Sample[]>([]);
    const [error, setError] = useState<string | null>(null);
    const asking = useRef(false);
    const generic = t("errors.generic");
    const shown = useRef(name);
    shown.current = name;

    useEffect(() => setSamples([]), [name]);

    const read = useCallback(async () => {
        if (name === "" || asking.current) return;
        asking.current = true;
        let answer: Awaited<ReturnType<typeof actions.trafficAction>>;
        try {
            answer = await actions.trafficAction({ routerId, interfaces: [name] });
        } catch {
            if (shown.current === name) setError(generic);
            return;
        } finally {
            asking.current = false;
        }
        if (shown.current !== name) return;
        if (answer.error !== undefined) return setError(answer.error);
        setError(null);
        const one: InterfaceTraffic | undefined = answer.interfaces.find((it) => it.name === name);
        if (one)
            setSamples((now) =>
                [...now, { t: Date.now(), rx: one.rxBps, tx: one.txBps }].slice(-KEEP)
            );
    }, [routerId, name, generic]);

    useEffect(() => {
        if (name === "") return;
        void read();
        return ui.pollWhileVisible(() => void read(), EVERY_MS);
    }, [read, name]);

    const latest = samples.at(-1);
    const from = samples[0]?.t ?? Date.now();
    const to = Math.max(latest?.t ?? from, from + 1);
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 flex-wrap items-end gap-2">
                <Field label={t("tools.interface")} className="w-56">
                    <ui.Select
                        aria-label={t("tools.interface")}
                        value={name}
                        onValueChange={setPicked}
                        searchable
                        options={interfaces.map((one) => ({ value: one.name, label: one.name }))}
                    />
                </Field>
                <p className="min-w-0 pb-2 text-xs text-muted-foreground">
                    {t("tools.traffic.hint")}
                </p>
            </div>
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            <div className="grid min-w-0 gap-3 md:grid-cols-2">
                <ui.TimeSeriesChart
                    label={t("tools.traffic.rx")}
                    points={samples.map((one) => ({ t: one.t, v: one.rx }))}
                    from={from}
                    to={to}
                    format={formatBps}
                    tone="primary"
                />
                <ui.TimeSeriesChart
                    label={t("tools.traffic.tx")}
                    points={samples.map((one) => ({ t: one.t, v: one.tx }))}
                    from={from}
                    to={to}
                    format={formatBps}
                    tone="success"
                />
            </div>
            <GraphingCard routerId={routerId} />
        </div>
    );
}

function GraphingCard({ routerId }: { routerId: string }) {
    const t = useTranslations("router");
    const [confirm, confirmElement] = useConfirm();
    const toast = ui.useToast();
    const [busy, setBusy] = useState(false);
    const state = useVpnRead(
        `router:tools:graphing:${routerId}`,
        () => actions.graphingAction(routerId),
        t("errors.generic")
    );

    async function enable() {
        const yes = await confirm({
            title: t("tools.graphing.enableTitle"),
            description: t("tools.graphing.enableBody"),
            confirmLabel: t("tools.graphing.enable")
        });
        if (!yes) return;
        setBusy(true);
        let answer: Awaited<ReturnType<typeof actions.enableGraphingAction>>;
        try {
            answer = await actions.enableGraphingAction(routerId);
        } catch {
            answer = { error: t("errors.generic") };
        } finally {
            setBusy(false);
        }
        if (answer.error !== undefined) await confirm({ title: answer.error, alert: true });
        else {
            state.set(answer);
            toast.show({ title: t("tools.graphing.enabled") });
        }
    }

    if (state.data === null)
        return state.error ? (
            <p role="alert" className="text-sm text-danger">
                {state.error}
            </p>
        ) : (
            <ui.Skeleton className="h-16 w-full" />
        );
    return (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
            <div className="min-w-0">
                <p className="text-sm font-medium">
                    {state.data.enabled ? t("tools.graphing.on") : t("tools.graphing.off")}
                </p>
                <p className="text-xs text-muted-foreground">
                    {state.data.enabled
                        ? t("tools.graphing.onBody", {
                              interfaces: state.data.interfaces.join(", ")
                          })
                        : t("tools.graphing.offBody")}
                </p>
            </div>
            {state.data.enabled ? null : (
                <ui.Button size="sm" variant="outline" onClick={enable} disabled={busy}>
                    {t("tools.graphing.enable")}
                </ui.Button>
            )}
            {confirmElement}
        </div>
    );
}
