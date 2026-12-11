"use client";

/**
 * The ticket printers and which one is the till's: add one (on the network,
 * plugged into this device, or through its print dialog), change or remove
 * one, print a test page, pick the till's. The choices save at once
 * (optimistic, back with the reason if the server refuses), so they need no
 * Save of the venue dialog around them. Below them, the virtual printers
 * ("Grill", "Pastry") the stations route to, each on one of these.
 */

import { HINT, TOUCH, TOUCH_ROW } from "./touch";
import { ListSkeleton } from "./skeleton-shapes";
import { Pencil, Plus, Printer, Trash2 } from "lucide-react";
import { unwrap, useHospitalityT } from "./i18n";
import type { PrinterView, VenuePrinting } from "../lib/printing";
import { useCallback, useEffect, useState } from "react";
import { Button, Select, useToast } from "@polaris/ui";
import { draftOf, emptyDraft, PrinterForm, type PrinterSave } from "./printer-form";
import { browserEnvironment, type Environment } from "../device-print/send";
import { forgetPairing, holderId, savePairing } from "../device-print/pairings";
import { PRINT_NOW_EVENT } from "./print-agent";
import { VirtualPrintersSection } from "./virtual-printers-section";
import { addPrinterAction, printTestPageAction, readPrintingAction, removePrinterAction, setBackupPrinterAction, setStationPrinterAction, setTillPrinterAction, updatePrinterAction } from "../actions/till";

const NONE = "none";
const PROBLEMS = ["paper-out", "cover-open", "error", "offline", "unreachable", "not-a-printer"] as const;

export function PrintersPanel({ venueId }: { venueId: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [state, setState] = useState<VenuePrinting | null>(null);
    /** The form open: "new", a printer's id, or none. */
    const [editing, setEditing] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    // Read after mount: what the browser offers, and this device's id, exist only in the browser.
    const [env, setEnv] = useState<Environment>({ secure: false, appleMobile: false });
    const [holder, setHolder] = useState<string | null>(null);
    useEffect(() => {
        setEnv(browserEnvironment());
        setHolder(holderId());
    }, []);
    const fail = (caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message });
    const load = useCallback(() => {
        unwrap(() => readPrintingAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => setState({ printers: answer.printers, till: answer.till, stations: answer.stations, stationNames: answer.stationNames, stationLabels: answer.stationLabels ?? {}, backup: answer.backup ?? {}, virtual: answer.virtual ?? [] }))
            .catch((caught: Error) => {
                setState({ printers: [], till: null, stations: {}, stationNames: [], backup: {}, virtual: [] });
                toast.show({ title: t("errors.loadFailed"), body: caught.message });
            });
    }, [venueId, t, toast]);
    useEffect(load, [load]);
    const [testing, setTesting] = useState<string | null>(null);
    const test = (id: string) => {
        setTesting(id);
        unwrap(() => printTestPageAction({ venueId, printerId: id }), t("print.slip.failed"))
            .then((answer) => {
                // A printer plugged into this device prints from here: ask for it now rather than at the next round.
                window.dispatchEvent(new Event(PRINT_NOW_EVENT));
                const printed = answer.printed;
                toast.show({ title: printed === "printed" || printed === "backup" ? t("print.test.sent") : printed === "noDrawer" ? t("print.slip.failed") : t(`print.slip.${printed}`) });
            })
            .catch((caught: Error) => toast.show({ title: t("print.slip.failed"), body: caught.message }))
            .finally(() => setTesting(null));
    };
    const save = ({ draft, pairing }: PrinterSave) => {
        const id = editing && editing !== "new" ? editing : null;
        setPending(true);
        const fields = { venueId, ...draft };
        unwrap(() => (id ? updatePrinterAction({ ...fields, printerId: id }) : addPrinterAction(fields)), t("errors.saveFailed"))
            .then((answer) => {
                const saved = answer.printer;
                // The device it was picked on keeps how to find it again; one that now belongs to another device is forgotten here.
                if (pairing && saved.holder && saved.holder === holder) savePairing(saved.id, pairing);
                else if (saved.holder !== holder) forgetPairing(saved.id);
                setEditing(null);
                // The first printer added becomes the till's: a bar with one printer needs no second step.
                if (!id && state && state.printers.length === 0 && !state.till) choose(saved.id);
                load();
                toast.show({ title: t("print.printers.savedTest"), actions: [{ label: t("print.test.short"), icon: <Printer aria-hidden />, run: async () => (test(saved.id), null) }] });
            })
            .catch(fail)
            .finally(() => setPending(false));
    };
    const remove = (id: string) => {
        setState((s) =>
            s
                ? {
                      ...s,
                      printers: s.printers.filter((p) => p.id !== id),
                      till: s.till === id ? null : s.till,
                      stations: Object.fromEntries(Object.entries(s.stations).filter(([, printer]) => printer !== id)),
                      backup: Object.fromEntries(Object.entries(s.backup).filter(([from, to]) => from !== id && to !== id))
                  }
                : s
        );
        forgetPairing(id);
        if (editing === id) setEditing(null);
        // Reloaded after: the virtual printers on it now show it gone.
        unwrap(() => removePrinterAction({ venueId, printerId: id }), t("errors.saveFailed")).then(load, (caught: Error) => { load(); fail(caught); });
    };
    const choose = (id: string | null) => {
        const before = state?.till ?? null;
        if (before === id) return;
        setState((s) => (s ? { ...s, till: id } : s));
        unwrap(() => setTillPrinterAction({ venueId, printerId: id }), t("errors.saveFailed")).catch((caught: Error) => {
            setState((s) => (s ? { ...s, till: before } : s));
            fail(caught);
        });
    };
    const chooseStation = (station: string, id: string | null) => {
        const before = state?.stations[station] ?? null;
        if (before === id) return;
        const put = (printer: string | null) =>
            setState((s) => {
                if (!s) return s;
                const stations = { ...s.stations };
                if (printer) stations[station] = printer;
                else delete stations[station];
                return { ...s, stations };
            });
        put(id);
        unwrap(() => setStationPrinterAction({ venueId, station, printerId: id }), t("errors.saveFailed")).catch((caught: Error) => {
            put(before);
            fail(caught);
        });
    };
    const chooseBackup = (printer: string, id: string | null) => {
        const before = state?.backup[printer] ?? null;
        if (before === id) return;
        const put = (backup: string | null) =>
            setState((s) => {
                if (!s) return s;
                const next = { ...s.backup };
                if (backup) next[printer] = backup;
                else delete next[printer];
                return { ...s, backup: next };
            });
        put(id);
        unwrap(() => setBackupPrinterAction({ venueId, printerId: printer, backupId: id }), t("errors.saveFailed")).catch((caught: Error) => {
            put(before);
            fail(caught);
        });
    };
    const problemText = (code: string) => (PROBLEMS.includes(code as never) ? t(`print.problems.${code as (typeof PROBLEMS)[number]}`) : code);
    const where = (p: PrinterView) => {
        const transport = p.transport ?? "lan";
        if (transport === "lan") return p.address;
        const on = p.holder && p.holder === holder ? t("print.printers.thisDevice") : t("print.printers.otherDevice");
        return [t(`print.transports.${transport}`), p.deviceLabel, on].filter(Boolean).join(" - ");
    };
    const form = (initial: ReturnType<typeof emptyDraft>, isEdit: boolean, key: string) => (
        <PrinterForm key={key} venueId={venueId} initial={initial} editing={isEdit} holder={holder} env={env} pending={pending} onSave={save} onCancel={() => setEditing(null)} />
    );
    return (
        <fieldset className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
            <legend className="mb-1 text-sm font-semibold">{t("print.printers.title")}</legend>
            <p className={HINT}>{t("print.printers.hint")}</p>
            {state === null ? <ListSkeleton count={2} /> : null}
            {state?.printers.length === 0 && editing !== "new" ? <p className="text-sm text-muted-foreground">{t("print.printers.empty")}</p> : null}
            {state?.printers.map((p) => (
                <div key={p.id} className="flex min-w-0 flex-col gap-2">
                    <div className={`flex min-w-0 items-center gap-3 rounded-md border border-border px-3 py-1.5 ${TOUCH_ROW}`}>
                        <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-sm" title={p.name}>{p.name}</span>
                            <span className="truncate text-xs text-muted-foreground" title={where(p)}>
                                {where(p)} - {t("print.printers.paperMm", { mm: p.paper })}
                                {p.problem ? ` - ${t("print.printers.problem", { problem: problemText(p.problem) })}` : ""}
                            </span>
                        </span>
                        <Button
                            type="button"
                            className={TOUCH}
                            variant="outline"
                            disabled={testing === p.id}
                            aria-disabled={testing === p.id}
                            aria-label={t("print.test.button", { name: p.name })}
                            title={t("print.test.button", { name: p.name })}
                            onClick={() => test(p.id)}
                        >
                            <Printer aria-hidden /> {t("print.test.short")}
                        </Button>
                        <Button
                            type="button"
                            className={TOUCH}
                            variant="ghost"
                            size="icon"
                            aria-label={t("print.printers.edit", { name: p.name })}
                            title={t("print.printers.edit", { name: p.name })}
                            aria-expanded={editing === p.id}
                            onClick={() => setEditing(editing === p.id ? null : p.id)}
                        >
                            <Pencil aria-hidden />
                        </Button>
                        <Button type="button" className={TOUCH} variant="ghost" size="icon" aria-label={t("print.printers.remove", { name: p.name })} onClick={() => remove(p.id)}>
                            <Trash2 aria-hidden />
                        </Button>
                    </div>
                    {editing === p.id ? form(draftOf(p), true, p.id) : null}
                </div>
            ))}
            {state && state.printers.length > 0 ? (
                <label className="flex min-w-0 flex-col gap-1 text-sm">
                    <span>{t("print.printers.till")}</span>
                    <Select
                        value={state.till ?? NONE}
                        onValueChange={(value) => choose(value === NONE ? null : value)}
                        options={[{ value: NONE, label: t("print.printers.tillNone") }, ...state.printers.map((p) => ({ value: p.id, label: p.name }))]}
                    />
                </label>
            ) : null}
            {state && state.printers.length > 0
                ? state.stationNames.map((station) => (
                      <label key={station} className="flex min-w-0 flex-col gap-1 text-sm">
                          <span className="truncate">{t("print.printers.station", { station: state.stationLabels?.[station] ?? (station === "kitchen" || station === "bar" ? t(`stations.${station}`) : station) })}</span>
                          <Select
                              value={state.stations[station] ?? NONE}
                              onValueChange={(value) => chooseStation(station, value === NONE ? null : value)}
                              options={[
                                  { value: NONE, label: t("print.printers.stationNone") },
                                  ...state.printers.map((p) => ({ value: p.id, label: p.name })),
                                  ...(state.virtual ?? []).filter((v) => !v.derived && !state.printers.some((p) => p.id === v.id)).map((v) => ({ value: v.id, label: v.name }))
                              ]}
                          />
                      </label>
                  ))
                : null}
            {state && state.printers.length > 1 ? (
                <div className="flex min-w-0 flex-col gap-2">
                    <span className="text-sm font-medium">{t("print.printers.backupTitle")}</span>
                    <span className="text-xs text-muted-foreground">{t("print.printers.backupHint")}</span>
                    {state.printers.map((p) => (
                        <label key={p.id} className="flex min-w-0 flex-col gap-1 text-sm">
                            <span className="truncate" title={p.name}>{t("print.printers.backup", { name: p.name })}</span>
                            <Select
                                value={state.backup[p.id] ?? NONE}
                                onValueChange={(value) => chooseBackup(p.id, value === NONE ? null : value)}
                                options={[{ value: NONE, label: t("print.printers.backupNone") }, ...state.printers.filter((other) => other.id !== p.id).map((other) => ({ value: other.id, label: other.name }))]}
                            />
                        </label>
                    ))}
                </div>
            ) : null}
            {state && state.printers.length > 0 ? <VirtualPrintersSection venueId={venueId} state={state} setState={setState} reload={load} /> : null}
            {editing === "new" ? (
                form(emptyDraft(), false, "new")
            ) : state ? (
                <div className="flex min-w-0">
                    <Button type="button" className={TOUCH} variant="outline" onClick={() => setEditing("new")}>
                        <Plus aria-hidden /> {t("print.printers.add")}
                    </Button>
                </div>
            ) : null}
        </fieldset>
    );
}
