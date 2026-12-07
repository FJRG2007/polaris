"use client";

/**
 * The close's count beyond the drawer: one field per way to pay the shift
 * took outside the cash (a card terminal's end-of-day batch, Bizum's
 * statement), typed blind - what each should be stays hidden until the Z, as
 * the cash does - and, once closed, each one's expected, counted and
 * difference; with the shift's voids, refunds, comps and discounts per kind.
 * A field left empty is not counted and not compared.
 */

import { HINT } from "./touch";
import { Input } from "@polaris/ui";
import { useHospitalityT } from "./i18n";
import { parsePrice } from "../model/catalog-csv";
import { methodLabel, type Tender } from "../model/tenders";
import type { MethodCount, MethodExpected, ShiftReport } from "../model/cash";

/** The typed counts as cents; null when one typed is not an amount. */
export function typedCounts(typed: Readonly<Record<string, string>>): Record<string, number> | null {
    const out: Record<string, number> = {};
    for (const [method, text] of Object.entries(typed)) {
        if (text.trim() === "") continue;
        const cents = parsePrice(text);
        if (cents === null) return null;
        out[method] = cents;
    }
    return out;
}

export function MethodCountFields(props: { methods: readonly MethodExpected[]; tenders: readonly Tender[]; value: Readonly<Record<string, string>>; onChange: (next: Record<string, string>) => void }) {
    const t = useHospitalityT();
    if (props.methods.length === 0) return null;
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <span className="text-sm font-medium">{t("count.otherMethods")}</span>
            <span className={HINT}>{t("count.otherMethodsHint")}</span>
            {props.methods.map((m) => {
                const name = methodLabel(m.method, props.tenders, t);
                const bad = (props.value[m.method] ?? "").trim() !== "" && parsePrice(props.value[m.method] ?? "") === null;
                return (
                    <label key={m.method} className="flex min-w-0 flex-col gap-1 text-sm">
                        <span className="truncate">{t("count.countedOf", { method: name })}</span>
                        <Input inputMode="decimal" value={props.value[m.method] ?? ""} placeholder="0,00" aria-invalid={bad} onChange={(e) => props.onChange({ ...props.value, [m.method]: e.target.value })} />
                    </label>
                );
            })}
        </div>
    );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
    return (
        <div className="flex min-w-0 items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate" title={label}>{label}</span>
            <span className={strong ? "shrink-0 font-semibold tabular-nums" : "shrink-0 tabular-nums"}>{value}</span>
        </div>
    );
}

export function ClosedMethods(props: { methods: readonly MethodCount[] | undefined; tenders: readonly Tender[]; money: (cents: number) => string }) {
    const t = useHospitalityT();
    if (!props.methods?.length) return null;
    return (
        <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-background p-3">
            {props.methods.map((m) => {
                const name = methodLabel(m.method, props.tenders, t);
                return (
                    <div key={m.method} className="flex min-w-0 flex-col gap-0.5">
                        <Line label={t("count.expectedOf", { method: name })} value={props.money(m.expected)} />
                        <Line label={t("count.countedOf", { method: name })} value={props.money(m.counted)} />
                        <Line label={m.difference < 0 ? t("till.short") : t("till.over")} value={props.money(Math.abs(m.difference))} strong />
                    </div>
                );
            })}
        </div>
    );
}

export function VoidSummary(props: { voids: ShiftReport["voids"]; money: (cents: number) => string }) {
    const t = useHospitalityT();
    if (!props.voids?.length) return null;
    return (
        <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-background p-3">
            <span className="text-sm font-semibold">{t("voids.zTitle")}</span>
            {props.voids.map((v) => (
                <Line key={v.kind} label={t("voids.zRow", { kind: t(`voids.kinds.${v.kind as "lineVoid"}`), count: v.count })} value={props.money(v.amount)} />
            ))}
        </div>
    );
}
