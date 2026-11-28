"use client";

/**
 * The ticket printers and which one is the till's: add one by the address it
 * prints on its self-test page, remove one, pick the till's. The choice saves
 * at once (optimistic, back with the reason if the server refuses), so it
 * needs no Save of the venue dialog around it.
 */

import { TOUCH } from "./touch";
import { Plus, Trash2 } from "lucide-react";
import { unwrap, useHospitalityT } from "./i18n";
import type { VenuePrinting } from "../lib/printing";
import { useCallback, useEffect, useState } from "react";
import { Button, Input, Select, Skeleton, useToast } from "@polaris/ui";
import { addressProblem, normalizeAddress } from "../model/print-schemas";
import { addPrinterAction, readPrintingAction, removePrinterAction, setTillPrinterAction } from "../actions/till";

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
            .then((answer) => setState({ printers: answer.printers, till: answer.till }))
            .catch((caught: Error) => {
                setState({ printers: [], till: null });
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
        setState((s) => (s ? { printers: s.printers.filter((p) => p.id !== id), till: s.till === id ? null : s.till } : s));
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
    const problemText = (code: string) => (PROBLEMS.includes(code as never) ? t(`print.problems.${code as (typeof PROBLEMS)[number]}`) : code);
    return (
        <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="text-sm font-medium">{t("print.printers.title")}</legend>
            <p className="text-xs text-muted-foreground">{t("print.printers.hint")}</p>
            {state === null ? <Skeleton className="h-10" /> : null}
            {state?.printers.length === 0 ? <p className="text-sm text-muted-foreground">{t("print.printers.empty")}</p> : null}
            {state?.printers.map((p) => (
                <div key={p.id} className="flex min-w-0 items-center gap-2">
                    <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-sm" title={p.name}>{p.name}</span>
                        <span className="truncate text-xs text-muted-foreground" title={p.address}>
                            {p.address} - {t("print.printers.paperMm", { mm: p.paper })}
                            {p.problem ? ` - ${t("print.printers.problem", { problem: problemText(p.problem) })}` : ""}
                        </span>
                    </span>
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
            <div className="flex min-w-0 flex-wrap items-end gap-2">
                <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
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
            {problem === "invalid" ? <span id="printer-address-hint" className="text-xs text-destructive">{t("print.printers.addressInvalid")}</span> : null}
        </fieldset>
    );
}
