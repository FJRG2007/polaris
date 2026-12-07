"use client";

/**
 * Settings > Payments: the cash drawer and what each way to pay does on
 * paying - open the drawer, print the receipt (always, on a tap, never),
 * offer a full invoice - and whether voiding what the kitchen has asks a
 * manager's PIN (off unless turned on). Every change saves at once
 * (optimistic, put back with the reason if the server refuses).
 */

import { HINT, TOUCH_ROW } from "./touch";
import { unwrap, useHospitalityT } from "./i18n";
import { ListSkeleton } from "./skeleton-shapes";
import type { VenuePrinting } from "../lib/printing";
import { readPrintingAction } from "../actions/till";
import { useCallback, useEffect, useState } from "react";
import type { CashSettings } from "../lib/cash-settings";
import { Select, Switch, cn, useToast } from "@polaris/ui";
import { readCashSettingsAction, saveCashDrawerAction, setVoidApprovalAction } from "../actions/cash-settings";
import { DRAWER_MODES, RECEIPT_CHOICES, ruleOf, type CashDrawer, type DrawerMode, type MethodRule, type ReceiptChoice } from "../model/cash-drawer";

const TILL = "till";

export function CashDrawerPanel({ venueId }: { venueId: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [state, setState] = useState<CashSettings | null>(null);
    const [printers, setPrinters] = useState<VenuePrinting["printers"]>([]);
    const load = useCallback(() => {
        unwrap(() => readCashSettingsAction({ venueId }), t("errors.loadFailed"))
            .then(setState)
            .catch((caught: Error) => toast.show({ title: t("errors.loadFailed"), body: caught.message }));
        unwrap(() => readPrintingAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => setPrinters(answer.printers))
            .catch(() => setPrinters([]));
    }, [venueId, t, toast]);
    useEffect(load, [load]);

    const saveDrawer = (next: CashDrawer) => {
        if (!state) return;
        const before = state.drawer;
        // A drawer on its own interface needs its device first: kept on screen until one is picked.
        setState({ ...state, drawer: next });
        if (next.mode === "standalone" && !next.printerId) return;
        unwrap(() => saveCashDrawerAction({ venueId, drawer: next }), t("errors.saveFailed")).catch((caught: Error) => {
            setState((s) => (s ? { ...s, drawer: before } : s));
            toast.show({ title: t("errors.saveFailed"), body: caught.message });
        });
    };
    const saveApproval = (on: boolean) => {
        if (!state) return;
        setState({ ...state, voidApproval: on });
        unwrap(() => setVoidApprovalAction({ venueId, on }), t("errors.saveFailed")).catch((caught: Error) => {
            setState((s) => (s ? { ...s, voidApproval: !on } : s));
            toast.show({ title: t("errors.saveFailed"), body: caught.message });
        });
    };

    if (!state) return <ListSkeleton count={3} />;
    const drawer = state.drawer;
    const inDrawer = (method: string) => state.methods.find((m) => m.method === method)?.inDrawer ?? false;
    const setRule = (method: string, patch: Partial<MethodRule>) =>
        saveDrawer({ ...drawer, methods: { ...drawer.methods, [method]: { ...ruleOf(drawer, method, inDrawer), ...patch } } });
    const methodName = (m: CashSettings["methods"][number]) => m.name ?? t(`pay.methods.${m.method as "cash"}`);
    const driven = drawer.mode === "printer" || drawer.mode === "standalone";
    const missingDevice = drawer.mode === "standalone" && !drawer.printerId;

    return (
        <fieldset className="flex min-w-0 flex-col gap-4 border-t border-border pt-4">
            <legend className="mb-1 text-sm font-semibold">{t("drawerSetup.title")}</legend>
            <p className={HINT}>{t("drawerSetup.hint")}</p>
            {/* Where the drawer is: four large choices, one tap each. */}
            <div role="radiogroup" aria-label={t("drawerSetup.where")} className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                {DRAWER_MODES.map((mode) => (
                    <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={drawer.mode === mode}
                        onClick={() => drawer.mode !== mode && saveDrawer({ ...drawer, mode: mode as DrawerMode, printerId: mode === "printer" || mode === "standalone" ? drawer.printerId : null })}
                        className={cn(
                            "flex min-h-14 min-w-0 flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-start transition-colors",
                            drawer.mode === mode ? "border-primary bg-primary/10" : "border-border bg-background hover:bg-muted"
                        )}
                    >
                        <span className="text-sm font-medium">{t(`drawerSetup.modes.${mode}`)}</span>
                        <span className="text-xs text-muted-foreground">{t(`drawerSetup.modeHints.${mode}`)}</span>
                    </button>
                ))}
            </div>
            {driven ? (
                <label className="flex min-w-0 flex-col gap-1 text-sm">
                    <span>{t(drawer.mode === "standalone" ? "drawerSetup.device" : "drawerSetup.printer")}{drawer.mode === "standalone" ? " *" : ""}</span>
                    <Select
                        value={drawer.printerId ?? TILL}
                        onValueChange={(value) => saveDrawer({ ...drawer, printerId: value === TILL ? null : value })}
                        options={[
                            ...(drawer.mode === "printer" ? [{ value: TILL, label: t("drawerSetup.tillPrinter") }] : [{ value: TILL, label: t("drawerSetup.pickDevice") }]),
                            ...printers.map((p) => ({ value: p.id, label: p.name }))
                        ]}
                    />
                    {missingDevice ? <span className="text-xs text-destructive">{t("drawerSetup.deviceNeeded")}</span> : null}
                    {printers.length === 0 ? <span className={HINT}>{t("drawerSetup.noPrinters")}</span> : null}
                </label>
            ) : null}
            <div className="flex min-w-0 flex-col gap-2">
                <span className="text-sm font-medium">{t("drawerSetup.onPayment")}</span>
                <span className={HINT}>{t("drawerSetup.onPaymentHint")}</span>
                {state.methods.map((m) => {
                    const rule = ruleOf(drawer, m.method, inDrawer);
                    const name = methodName(m);
                    return (
                        <div key={m.method} className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-background p-3">
                            <span className="truncate text-sm font-semibold" title={name}>{name}</span>
                            <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-2">
                                <label className={cn("flex min-w-0 items-center gap-2 text-sm", TOUCH_ROW)}>
                                    <Switch checked={rule.drawer} disabled={!driven && drawer.mode !== "manual"} onChange={(on) => setRule(m.method, { drawer: on })} aria-label={`${name}: ${t("drawerSetup.opensDrawer")}`} />
                                    <span>{t("drawerSetup.opensDrawer")}</span>
                                </label>
                                <label className={cn("flex min-w-0 items-center gap-2 text-sm", TOUCH_ROW)}>
                                    <Switch checked={rule.invoice} onChange={(on) => setRule(m.method, { invoice: on })} aria-label={`${name}: ${t("drawerSetup.offersInvoice")}`} />
                                    <span>{t("drawerSetup.offersInvoice")}</span>
                                </label>
                                <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-sm">
                                    <span className="text-xs text-muted-foreground">{t("drawerSetup.receipt")}</span>
                                    <Select
                                        value={rule.receipt}
                                        onValueChange={(value) => setRule(m.method, { receipt: value as ReceiptChoice })}
                                        options={RECEIPT_CHOICES.map((choice) => ({ value: choice, label: t(`drawerSetup.receipts.${choice}`) }))}
                                    />
                                </label>
                            </div>
                        </div>
                    );
                })}
            </div>
            <label className={cn("flex min-w-0 items-start gap-3 text-sm", TOUCH_ROW)}>
                <Switch checked={state.voidApproval} onChange={saveApproval} aria-label={t("drawerSetup.voidApproval")} />
                <span className="flex min-w-0 flex-col">
                    <span className="font-medium">{t("drawerSetup.voidApproval")}</span>
                    <span className={HINT}>{t("drawerSetup.voidApprovalHint")}</span>
                </span>
            </label>
        </fieldset>
    );
}
