"use client";

/**
 * A machine to another hypervisor. Both are asked first, so what is on the
 * button is what will happen: it keeps running, it stops for a moment, or it
 * cannot go and why. The move itself goes on after this closes.
 */

import { useVmT } from "./i18n";
import * as actions from "../actions/machines";
import type { MovePlan } from "../lib/move-plan";
import { useEffect, useRef, useState } from "react";
import type { ConnectionView } from "../lib/service";
import { CircleCheck, RefreshCw, TriangleAlert } from "lucide-react";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Select, Skeleton } from "@polaris/ui";

export function MoveDialog({
    target,
    connections,
    onClose,
    onStarted
}: {
    target: { connectionId: string; name: string };
    connections: readonly ConnectionView[];
    onClose: () => void;
    onStarted: () => void | Promise<void>;
}) {
    const t = useVmT();
    const others = connections.filter((one) => one.id !== target.connectionId);
    const [to, setTo] = useState(others.length === 1 ? others[0]!.id : "");
    const [plan, setPlan] = useState<MovePlan | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [starting, setStarting] = useState(false);
    const [updating, setUpdating] = useState<string | null>(null);
    const asked = useRef(0);

    const check = async (toConnectionId: string) => {
        const turn = ++asked.current;
        setPlan(null);
        const answer = await actions.movePlanAction({ ...target, toConnectionId });
        // Another hypervisor was picked while this one answered.
        if (turn !== asked.current) return;
        if (answer.ok) setPlan(answer.plan);
        else setError(answer.error);
    };

    useEffect(() => {
        setError(null);
        if (to) void check(to);
    }, [to]); // eslint-disable-line react-hooks/exhaustive-deps

    const possible = plan !== null && plan.problems.length === 0;
    const submit = async () => {
        if (!plan || !possible || starting) return;
        setStarting(true);
        setError(null);
        const answer = await actions.moveAction({ ...target, toConnectionId: to, mode: plan.mode });
        setStarting(false);
        if (answer.ok) return onStarted();
        setError(answer.error);
        void check(to);
    };

    // Those Polaris signs in to as this reader; the others are updated by whoever runs them.
    const behind = (plan?.behind ?? []).flatMap((which) => connections.find((one) => one.id === (which === "here" ? target.connectionId : to) && one.console) ?? []);
    const update = async (connection: ConnectionView) => {
        if (updating) return;
        setUpdating(connection.id);
        setError(null);
        const answer = await actions.updateIncusAction(connection.id);
        if (!answer.ok) setError(answer.error);
        await check(to);
        setUpdating(null);
    };

    const label = plan?.mode === "short" ? "move.submitShort" : plan?.mode === "off" ? "move.submitOff" : "move.submitLive";
    return (
        <Dialog open onOpenChange={(next) => !next && !starting && !updating && onClose()}>
            <DialogContent className="w-[min(32rem,calc(100vw-2rem))] max-w-none">
                <DialogHeader>
                    <DialogTitle className="truncate">{t("move.title", { name: target.name })}</DialogTitle>
                    <DialogDescription>{t("move.description")}</DialogDescription>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    <div className="flex flex-col gap-1 text-sm">
                        <span>{t("move.to")}</span>
                        <Select
                            value={to}
                            onValueChange={setTo}
                            disabled={starting || updating !== null}
                            placeholder={t("move.pick")}
                            aria-label={t("move.to")}
                            options={others.map((one) => ({ value: one.id, label: one.name }))}
                        />
                    </div>
                    <div aria-live="polite" className="flex flex-col gap-2 text-sm">
                        {to && !plan && !error && (
                            <>
                                <span className="sr-only">{t("move.checking")}</span>
                                <Skeleton className="h-5 w-full" />
                                <Skeleton className="h-5 w-2/3" />
                            </>
                        )}
                        {plan?.problems.map((problem) => (
                            <Line key={problem} good={false}>
                                {t(`move.problems.${problem}`)}
                            </Line>
                        ))}
                        {plan && possible && (
                            <>
                                <Line good={plan.mode !== "short"}>
                                    {t(`move.modes.${plan.mode}`)}
                                    {plan.reason && <span className="block text-muted-foreground">{t(`move.reasons.${plan.reason}`)}</span>}
                                </Line>
                                {behind.map((one) => (
                                    <div key={one.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-6">
                                        <Button type="button" size="sm" variant="secondary" disabled={updating !== null || starting} onClick={() => void update(one)}>
                                            <RefreshCw aria-hidden className={`size-4 shrink-0 ${updating === one.id ? "animate-spin" : ""}`} />
                                            {t(updating === one.id ? "move.updating" : "move.update", { name: one.name })}
                                        </Button>
                                        <span className="text-xs text-muted-foreground">{t("move.updateHint")}</span>
                                    </div>
                                ))}
                                <Line good={!plan.newAddress}>{t(plan.newAddress ? "move.newAddress" : "move.sameAddress")}</Line>
                            </>
                        )}
                        {error && (
                            <p role="alert" className="text-danger-ink">
                                {error}
                            </p>
                        )}
                    </div>
                </div>
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose} disabled={starting || updating !== null}>
                        {t("cancel")}
                    </Button>
                    <Button type="button" onClick={() => void submit()} disabled={!possible || starting || updating !== null}>
                        {t(starting ? "move.starting" : label)}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function Line({ good, children }: { good: boolean; children: React.ReactNode }) {
    const Icon = good ? CircleCheck : TriangleAlert;
    return (
        <div className="flex items-start gap-2">
            <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${good ? "text-success-ink" : "text-warning-ink"}`} />
            <div className="min-w-0 flex-1">{children}</div>
        </div>
    );
}
