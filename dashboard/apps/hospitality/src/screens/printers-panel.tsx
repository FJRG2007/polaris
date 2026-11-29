"use client";

/**
 * The ticket printers and which one is the till's: add one by the address it
 * prints on its self-test page, remove one, pick the till's. The choice saves
 * at once (optimistic, back with the reason if the server refuses), so it
 * needs no Save of the venue dialog around it.
 */

import { TOUCH } from "./touch";
import { Plus, Printer, Trash2 } from "lucide-react";
import { unwrap, useHospitalityT } from "./i18n";
import type { VenuePrinting } from "../lib/printing";
import { useCallback, useEffect, useState } from "react";
import { Button, Input, Select, Skeleton, settingType, useToast } from "@polaris/ui";
import { addressProblem, normalizeAddress } from "../model/print-schemas";
import { addPrinterAction, printTestPageAction, readPrintingAction, removePrinterAction, setBackupPrinterAction, setStationPrinterAction, setTillPrinterAction } from "../actions/till";

const PAPERS = ["80", "58", "76"] as const;
const NONE = "none";
const PROBLEMS = ["paper-out", "cover-open", "error", "offline", "unreachable", "not-a-printer"] as const;

export function PrintersPanel({ venueId }: { venueId: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [state, setState] = useState<VenuePrinting | null>(null);
    const [name, setName] = useState("");
    const [address, setAddress] = useState("");
    const [paper, setPaper] = useState<(typeof PAPERS)[number]>("80");
    const [pending, setPending] = useState(false);
    const fail = (caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message });
    const load = useCallback(() => {
        unwrap(() => readPrintingAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => setState({ printers: answer.printers, till: answer.till, stations: answer.stations, stationNames: answer.stationNames, backup: answer.backup ?? {} }))
            .catch((caught: Error) => {
                setState({ printers: [], till: null, stations: {}, stationNames: [], backup: {} });
                toast.show({ title: t("errors.loadFailed"), body: caught.message });
            });
    }, [venueId, t, toast]);
    useEffect(load, [load]);
    const problem = addressProblem(address);
    const ready = name.trim() !== "" && problem === null && !pending;
    const add = () => {
        if (!ready) return;
        setPending(true);
        unwrap(() => addPrinterAction({ venueId, name: name.trim(), address: normalizeAddress(address), paper }), t("errors.saveFailed"))
            .then((answer) => {
                setName("");
                setAddress("");
                // The first printer added becomes the till's: a bar with one printer needs no second step.
                if (state && state.printers.length === 0 && !state.till) choose(answer.printer.id);
                load();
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
        unwrap(() => removePrinterAction({ venueId, printerId: id }), t("errors.saveFailed")).catch((caught: Error) => { load(); fail(caught); });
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
    const [testing, setTesting] = useState<string | null>(null);
    const test = (id: string) => {
        setTesting(id);
        unwrap(() => printTestPageAction({ venueId, printerId: id }), t("print.slip.failed"))
            .then((answer) => toast.show({ title: answer.printed === "printed" || answer.printed === "backup" ? t("print.test.sent") : t(`print.slip.${answer.printed}`) }))
            .catch((caught: Error) => toast.show({ title: t("print.slip.failed"), body: caught.message }))
            .finally(() => setTesting(null));
    };
    const problemText = (code: string) => (PROBLEMS.includes(code as never) ? t(`print.problems.${code as (typeof PROBLEMS)[number]}`) : code);
    return (
        <fieldset className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
            <legend className="mb-1 text-sm font-semibold">{t("print.printers.title")}</legend>
            <p className={settingType.hint}>{t("print.printers.hint")}</p>
            {state === null ? <Skeleton className="h-10" /> : null}
            {state?.printers.length === 0 ? <p className="text-sm text-muted-foreground">{t("print.printers.empty")}</p> : null}
            {state?.printers.map((p) => (
                <div key={p.id} className="flex min-h-11 min-w-0 items-center gap-3 rounded-md border border-border px-3 py-1.5">
                    <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-sm" title={p.name}>{p.name}</span>
                        <span className="truncate text-xs text-muted-foreground" title={p.address}>
                            {p.address} - {t("print.printers.paperMm", { mm: p.paper })}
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
                    <Button type="button" className={TOUCH} variant="ghost" size="icon" aria-label={t("print.printers.remove", { name: p.name })} onClick={() => remove(p.id)}>
                        <Trash2 aria-hidden />
                    </Button>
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
                          <span className="truncate">{t("print.printers.station", { station: station === "kitchen" || station === "bar" ? t(`stations.${station}`) : station })}</span>
                          <Select
                              value={state.stations[station] ?? NONE}
                              onValueChange={(value) => chooseStation(station, value === NONE ? null : value)}
                              options={[{ value: NONE, label: t("print.printers.stationNone") }, ...state.printers.map((p) => ({ value: p.id, label: p.name }))]}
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
            <div className="flex min-w-0 flex-wrap items-end gap-2">
                <label className="flex min-w-48 flex-1 basis-48 flex-col gap-1 text-sm">
                    <span>{t("print.printers.name")} *</span>
                    <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-required />
                </label>
                <label className="flex w-40 flex-col gap-1 text-sm">
                    <span>{t("print.printers.address")} *</span>
                    <Input
                        value={address}
                        inputMode="decimal"
                        placeholder="192.168.1.50"
                        maxLength={15}
                        onChange={(e) => setAddress(e.target.value)}
                        aria-required
                        aria-invalid={problem === "invalid"}
                        aria-describedby={problem === "invalid" ? "printer-address-hint" : undefined}
                    />
                </label>
                <label className="flex w-28 flex-col gap-1 text-sm">
                    <span>{t("print.printers.paper")}</span>
                    <Select value={paper} onValueChange={(value) => setPaper(value as (typeof PAPERS)[number])} options={PAPERS.map((mm) => ({ value: mm, label: t("print.printers.paperMm", { mm }) }))} />
                </label>
                <Button type="button" className={TOUCH} variant="outline" disabled={!ready} aria-disabled={!ready} onClick={add}>
                    <Plus aria-hidden /> {t("print.printers.add")}
                </Button>
            </div>
            {problem === "invalid" ? <span id="printer-address-hint" className="text-xs text-danger">{t("print.printers.addressInvalid")}</span> : null}
        </fieldset>
    );
}
