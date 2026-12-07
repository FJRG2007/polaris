"use client";

/**
 * The X report on paper, and the venue's past Z reports with a reprint each.
 * A manager reads the day so far without closing it, and a lost or faded Z
 * comes out again marked as a copy.
 */

import { Printer } from "lucide-react";
import { TOUCH, TOUCH_ROW } from "./touch";
import type { ClosedShift } from "../lib/till";
import { useHospitalityFormat } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { LinesSkeleton } from "./skeleton-shapes";
import type { PrintOutcome } from "../lib/printing";
import { useCallback, useEffect, useState } from "react";
import { Button, cn, settingType, useToast } from "@polaris/ui";
import { printXAction, readClosedShiftsAction, reprintZAction } from "../actions/till";

const PRINTED: readonly PrintOutcome[] = ["printed", "backup"];

/** One toast for any report print: printed, or why not. */
function usePrintToast() {
    const t = useHospitalityT();
    const toast = useToast();
    return useCallback(
        (printed: PrintOutcome, done: string, failed: string) =>
            PRINTED.includes(printed) ? toast.show({ title: done }) : toast.show({ title: failed, body: t(`print.slip.${printed}`) }),
        [t, toast]
    );
}

/** Prints the open shift's X on the till printer. */
export function PrintXButton({ venueId }: { venueId: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const say = usePrintToast();
    const [busy, setBusy] = useState(false);
    return (
        <Button
            className={TOUCH}
            variant="outline"
            disabled={busy}
            onClick={() => {
                setBusy(true);
                unwrap(() => printXAction({ venueId }), t("errors.saveFailed"))
                    .then((x) => say(x.printed, t("till.xPrinted"), t("till.xNotPrinted")))
                    .catch((caught: Error) => toast.show({ title: t("till.xNotPrinted"), body: caught.message }))
                    .finally(() => setBusy(false));
            }}
        >
            <Printer aria-hidden /> {t("till.printX")}
        </Button>
    );
}

/** The venue's closed shifts, newest first, a page at a time, each printable again. */
export function PastZReports({ venueId, money, refreshKey }: { venueId: string; money: (cents: number) => string; refreshKey?: unknown }) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const toast = useToast();
    const say = usePrintToast();
    const [shifts, setShifts] = useState<ClosedShift[] | null>(null);
    const [more, setMore] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const [printing, setPrinting] = useState<string | null>(null);

    const load = useCallback(
        (before?: number) =>
            unwrap(() => readClosedShiftsAction({ venueId, before }), t("errors.loadFailed"))
                .then((page) => {
                    setFailed(null);
                    setShifts((shown) => (before === undefined ? page.shifts : [...(shown ?? []), ...page.shifts]));
                    setMore(page.more);
                })
                .catch((caught: Error) => setFailed(caught.message)),
        [venueId, t]
    );
    useEffect(() => {
        void load();
    }, [load, refreshKey]);

    const reprint = (shift: ClosedShift) => {
        setPrinting(shift.shiftId);
        unwrap(() => reprintZAction({ shiftId: shift.shiftId }), t("errors.saveFailed"))
            .then((x) => say(x.printed, t("till.zPrinted"), t("till.zNotPrinted")))
            .catch((caught: Error) => toast.show({ title: t("till.zNotPrinted"), body: caught.message }))
            .finally(() => setPrinting(null));
    };

    return (
        <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-background p-4" aria-labelledby="hospitality-past-z">
            <h3 id="hospitality-past-z" className="text-base font-semibold">{t("till.pastZ")}</h3>
            {shifts === null && !failed ? <LinesSkeleton count={3} /> : null}
            {failed && shifts === null ? (
                <div className="flex min-w-0 flex-wrap items-center gap-3">
                    <p role="alert" className={cn(settingType.small, "min-w-0 flex-[1_1_16rem] text-destructive")}>{failed}</p>
                    <Button className={TOUCH} variant="outline" onClick={() => void load()}>{t("actions.retry")}</Button>
                </div>
            ) : null}
            {shifts?.length === 0 ? <p className="text-sm text-muted-foreground">{t("till.pastZEmpty")}</p> : null}
            {shifts?.map((shift) => {
                const difference = shift.counted - shift.expected;
                return (
                    <div key={shift.shiftId} className={`flex min-h-8 min-w-0 flex-wrap items-center gap-3 border-t border-border/60 pt-3 first-of-type:border-t-0 first-of-type:pt-0 ${TOUCH_ROW}`}>
                        <span className="flex min-w-0 flex-[1_1_16rem] flex-col">
                            <span className="truncate font-medium">{t("till.zTitle", { number: shift.zNumber })}</span>
                            <span className={cn(settingType.small, "truncate text-muted-foreground")} title={shift.closedByName}>
                                {t("till.pastZBy", { when: format.dateTime(shift.closedAt), name: shift.closedByName })}
                            </span>
                        </span>
                        <span className={cn("shrink-0 tabular-nums", difference < 0 ? "text-destructive" : "text-muted-foreground")}>
                            {`${t(difference < 0 ? "till.short" : "till.over")} ${money(Math.abs(difference))}`}
                        </span>
                        {shift.methodsCounted ? (
                            <span className={cn("shrink-0 tabular-nums", (shift.methodsDifference ?? 0) < 0 ? "text-destructive" : "text-muted-foreground")}>
                                {`${t("count.otherMethods")}: ${t((shift.methodsDifference ?? 0) < 0 ? "till.short" : "till.over")} ${money(Math.abs(shift.methodsDifference ?? 0))}`}
                            </span>
                        ) : null}
                        <Button className={TOUCH} variant="outline" disabled={printing === shift.shiftId} onClick={() => reprint(shift)}>
                            <Printer aria-hidden /> {t("till.zPrintAgain")}
                        </Button>
                    </div>
                );
            })}
            {more && shifts && shifts.length > 0 ? (
                <Button className={TOUCH} variant="ghost" onClick={() => void load(shifts[shifts.length - 1]!.zNumber)}>
                    {t("till.pastZOlder")}
                </Button>
            ) : null}
        </section>
    );
}
