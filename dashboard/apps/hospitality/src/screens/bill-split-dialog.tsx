"use client";

/**
 * Splitting what is left of the bill: N equal parts, or each guest's own
 * percentage (model/bill-split). Every part is charged on its own with its
 * exact amount, and the parts add up to the bill to the cent. Moving items to
 * another table is the existing split, offered from here too.
 */

import { TOUCH } from "./touch";
import { useState } from "react";
import { useHospitalityT } from "./i18n";
import { useHospitalityFormat } from "./format";
import { ArrowRightLeft, Check, Euro, Minus, Plus } from "lucide-react";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Input, cn } from "@polaris/ui";
import * as split from "../model/bill-split";

export function BillSplitDialog(props: {
    plan: split.SplitPlan;
    money: (cents: number) => string;
    onChange: (plan: split.SplitPlan) => void;
    /** Charges one part: the payment opens with its amount. */
    onCharge: (index: number, amount: number) => void;
    /** Moving some items to another table instead; absent where there is no table. */
    onMoveItems?: () => void;
    onClose: () => void;
}) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const { plan } = props;
    const locked = plan.paid.length > 0;
    const shares = split.planShares(plan);
    const check = plan.mode === "percent" ? split.checkPercents(plan.percents) : "ok";
    /** What is being typed in a percentage box, kept as typed until it reads as a number. */
    const [typed, setTyped] = useState<Record<number, string>>({});
    const left = split.percentLeft(plan.percents);
    const typePercent = (index: number, text: string) => {
        setTyped((all) => ({ ...all, [index]: text }));
        const value = split.parsePercent(text);
        if (value === null) return;
        const next = split.setPercent(plan.percents, index, value);
        // The last part was filled in for the guest: its box shows the new figure, not an old one.
        setTyped((all) => ({ ...all, [index]: text, [next.length - 1]: index === next.length - 1 ? text : split.percentText(next[next.length - 1] ?? 0) }));
        props.onChange({ ...plan, percents: next });
    };
    const percentShown = (index: number) => typed[index] ?? split.percentText(plan.percents[index] ?? 0);
    const modes = [
        { id: "even" as const, label: t("billSplit.even") },
        { id: "percent" as const, label: t("billSplit.percent") }
    ];
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent phone="full" className="flex flex-col gap-4 overflow-hidden sm:max-w-lg">
                <DialogHeader className="min-w-0">
                    <DialogTitle>{t("billSplit.title")}</DialogTitle>
                    <DialogDescription className="tabular-nums">{t("billSplit.of", { amount: props.money(plan.base) })}</DialogDescription>
                </DialogHeader>
                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("billSplit.title")}>
                    {modes.map((m) => (
                        <Button
                            key={m.id}
                            role="radio"
                            aria-checked={plan.mode === m.id}
                            disabled={locked && plan.mode !== m.id}
                            variant="outline"
                            className={cn("min-w-0", TOUCH, plan.mode === m.id && "border-foreground bg-foreground text-background hover:border-foreground hover:bg-foreground/90")}
                            onClick={() => { setTyped({}); props.onChange({ ...plan, mode: m.id, percents: split.evenPercents(plan.parts) }); }}
                        >
                            <span className="truncate" title={m.label}>{m.label}</span>
                        </Button>
                    ))}
                </div>
                <div className="flex min-w-0 items-center gap-2">
                    <Button className={TOUCH} variant="outline" size="icon" aria-label={t("billSplit.fewer")} disabled={locked || plan.parts <= split.MIN_PARTS} onClick={() => { setTyped({}); props.onChange(split.withParts(plan, plan.parts - 1)); }}>
                        <Minus aria-hidden />
                    </Button>
                    <output className="min-w-0 flex-1 truncate text-center font-medium tabular-nums" aria-live="polite">{t("billSplit.parts", { count: plan.parts })}</output>
                    <Button className={TOUCH} variant="outline" size="icon" aria-label={t("billSplit.more")} disabled={locked || plan.parts >= split.MAX_PARTS} onClick={() => { setTyped({}); props.onChange(split.withParts(plan, plan.parts + 1)); }}>
                        <Plus aria-hidden />
                    </Button>
                </div>
                <ol className="-mx-1 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-1 pb-1">
                    {Array.from({ length: plan.parts }, (_, i) => {
                        const paid = plan.paid.includes(i);
                        const amount = shares[i];
                        const text = percentShown(i);
                        const bad = plan.mode === "percent" && split.parsePercent(text) === null;
                        return (
                            <li key={i} className={cn("flex min-w-0 flex-wrap items-center gap-2 rounded-lg border p-2", paid && "bg-muted/50")} data-split-part={i}>
                                <span className="min-w-0 flex-1 basis-20 truncate text-sm font-medium">{t("billSplit.part", { n: i + 1 })}</span>
                                {plan.mode === "percent" ? (
                                    <span className="flex shrink-0 items-center gap-1">
                                        <Input
                                            className="w-20 text-end tabular-nums"
                                            inputMode="decimal"
                                            value={text}
                                            disabled={locked}
                                            aria-label={t("billSplit.percentOf", { n: i + 1 })}
                                            aria-invalid={bad || undefined}
                                            onChange={(e) => typePercent(i, e.target.value)}
                                            onBlur={() => setTyped((all) => {
                                                const next = { ...all };
                                                delete next[i];
                                                return next;
                                            })}
                                        />
                                        <span className="text-sm text-muted-foreground" aria-hidden>%</span>
                                    </span>
                                ) : null}
                                <span className="w-24 shrink-0 text-end font-semibold tabular-nums">{amount !== undefined ? props.money(amount) : "-"}</span>
                                {paid ? (
                                    <span className="flex shrink-0 items-center gap-1 text-sm font-medium text-success-ink">
                                        <Check className="size-4" aria-hidden /> {t("billSplit.paid")}
                                    </span>
                                ) : (
                                    <Button className={cn("shrink-0", TOUCH)} size="sm" variant="primary" disabled={amount === undefined || amount <= 0 || check !== "ok"} onClick={() => amount !== undefined && props.onCharge(i, amount)}>
                                        <Euro aria-hidden /> {t("billSplit.charge")}
                                    </Button>
                                )}
                            </li>
                        );
                    })}
                </ol>
                {plan.mode === "percent" && check !== "ok" ? (
                    <div className="flex min-w-0 flex-wrap items-center gap-2" role="status">
                        <p className="min-w-0 flex-[1_1_16rem] text-sm text-warning-ink">
                            {check === "zero" ? t("billSplit.zero") : check === "under" ? t("billSplit.left", { percent: format.rate(left) }) : t("billSplit.over", { percent: format.rate(-left) })}
                        </p>
                        <Button className={cn("shrink-0", TOUCH)} size="sm" variant="outline" disabled={locked} onClick={() => { setTyped({}); props.onChange({ ...plan, percents: split.evenPercents(plan.parts) }); }}>
                            {t("billSplit.evenOut")}
                        </Button>
                    </div>
                ) : null}
                {plan.mode === "percent" && Object.values(typed).some((x) => split.parsePercent(x) === null) ? (
                    <p className="text-sm text-danger-ink" role="alert">{t("billSplit.invalid")}</p>
                ) : null}
                {props.onMoveItems && !locked ? (
                    <Button className={cn("shrink-0", TOUCH)} variant="ghost" onClick={props.onMoveItems}>
                        <ArrowRightLeft aria-hidden /> {t("billSplit.moveItems")}
                    </Button>
                ) : null}
            </DialogContent>
        </Dialog>
    );
}

