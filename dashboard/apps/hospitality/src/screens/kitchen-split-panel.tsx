"use client";

/**
 * Settings > Printers: how one order splits into papers. Each station's lines
 * print on that station's printer (chosen above, with the categories and
 * items routed to the station in the menu), so drinks and food come out as
 * two tickets - on two printers, or torn apart on one. Here: extra printers a
 * station's paper also prints on (a copy at the pass), and whether stations
 * sharing a printer get one paper or one each. Saves at once.
 */

import { HINT, TOUCH, TOUCH_ROW } from "./touch";
import { unwrap, useHospitalityT } from "./i18n";
import type { VenuePrinting } from "../lib/printing";
import { readPrintingAction } from "../actions/till";
import { useCallback, useEffect, useState } from "react";
import { Button, Switch, cn, useToast } from "@polaris/ui";
import { saveKitchenSplitAction } from "../actions/cash-settings";

export function KitchenSplitPanel({ venueId }: { venueId: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [state, setState] = useState<VenuePrinting | null>(null);
    const load = useCallback(() => {
        unwrap(() => readPrintingAction({ venueId }), t("errors.loadFailed"))
            .then(setState)
            .catch(() => setState(null));
    }, [venueId, t]);
    useEffect(load, [load]);
    if (!state || state.printers.length === 0 || state.stationNames.length === 0) return null;
    const copies = state.copies ?? {};
    const combine = state.combine === true;
    const save = (nextCopies: Record<string, string[]>, nextCombine: boolean) => {
        const before = state;
        setState({ ...state, copies: nextCopies, combine: nextCombine });
        unwrap(() => saveKitchenSplitAction({ venueId, copies: nextCopies, combine: nextCombine }), t("errors.saveFailed")).catch((caught: Error) => {
            setState(before);
            toast.show({ title: t("errors.saveFailed"), body: caught.message });
        });
    };
    const label = (station: string) => state.stationLabels?.[station] ?? (station === "kitchen" || station === "bar" ? t(`stations.${station}`) : station);
    const toggle = (station: string, printerId: string) => {
        const now = copies[station] ?? [];
        const next = now.includes(printerId) ? now.filter((id) => id !== printerId) : [...now, printerId].slice(0, 4);
        const all = { ...copies, [station]: next };
        if (next.length === 0) delete all[station];
        save(all, combine);
    };
    return (
        <fieldset className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
            <legend className="mb-1 text-sm font-semibold">{t("splitPrint.title")}</legend>
            <p className={HINT}>{t("splitPrint.hint")}</p>
            <label className={cn("flex min-w-0 items-start gap-3 text-sm", TOUCH_ROW)}>
                <Switch checked={combine} onChange={(on) => save(copies, on)} aria-label={t("splitPrint.combine")} />
                <span className="flex min-w-0 flex-col">
                    <span className="font-medium">{t("splitPrint.combine")}</span>
                    <span className={HINT}>{t(combine ? "splitPrint.combineOn" : "splitPrint.combineOff")}</span>
                </span>
            </label>
            {state.stationNames.map((station) => {
                const own = state.stations[station];
                const others = state.printers.filter((p) => p.id !== own);
                return (
                    <div key={station} className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-background p-3">
                        <span className="truncate text-sm font-semibold">{label(station)}</span>
                        {!own ? (
                            <span className={HINT}>{t("splitPrint.noPrinter")}</span>
                        ) : (
                            <>
                                <span className="text-xs text-muted-foreground">{t("splitPrint.alsoOn")}</span>
                                <div className="flex min-w-0 flex-wrap gap-2">
                                    {others.map((p) => {
                                        const on = (copies[station] ?? []).includes(p.id);
                                        return (
                                            <Button key={p.id} type="button" className={cn(TOUCH, "max-w-full")} variant={on ? "primary" : "outline"} aria-pressed={on} onClick={() => toggle(station, p.id)}>
                                                <span className="truncate" title={p.name}>{p.name}</span>
                                            </Button>
                                        );
                                    })}
                                    {others.length === 0 ? <span className={HINT}>{t("splitPrint.onePrinter")}</span> : null}
                                </div>
                            </>
                        )}
                    </div>
                );
            })}
        </fieldset>
    );
}
