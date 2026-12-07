"use client";

/**
 * The virtual printers ("Kitchen", "Grill", "Pastry", "Bar"), each printing on
 * one of the venue's printers: make, rename, move or remove one, set its
 * copies, print a test page headed by its name, and move everything off a
 * printer that broke in one step. Every printer stands for itself until one is
 * made, so a venue that never opens this keeps printing as before.
 */

import { PRINT_NOW_EVENT } from "./print-agent";
import { HINT, TOUCH, TOUCH_ROW } from "./touch";
import { unwrap, useHospitalityT } from "./i18n";
import { Button, Input, Select, useToast } from "@polaris/ui";
import { useState, type Dispatch, type SetStateAction } from "react";
import type { VenuePrinting, VirtualPrinterView } from "../lib/printing";
import { ArrowRightLeft, Pencil, Plus, Printer, Trash2 } from "lucide-react";
import { printVirtualTestPageAction, reassignPrinterAction, removeVirtualPrinterAction, saveVirtualPrinterAction } from "../actions/till";

const NAME_MAX = 40;
const COPIES = [1, 2, 3, 4, 5] as const;

interface Draft {
    readonly name: string;
    readonly printerId: string;
    readonly copies: number;
}

export function VirtualPrintersSection({ venueId, state, setState, reload }: { venueId: string; state: VenuePrinting; setState: Dispatch<SetStateAction<VenuePrinting | null>>; reload: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    /** The form open: "new", a virtual printer's id, or none. */
    const [editing, setEditing] = useState<string | null>(null);
    const [draft, setDraft] = useState<Draft>({ name: "", printerId: "", copies: 1 });
    const [pending, setPending] = useState(false);
    const [testing, setTesting] = useState<string | null>(null);
    const [from, setFrom] = useState<string>("");
    const [to, setTo] = useState<string>("");
    const virtual = state.virtual ?? [];
    const printerName = (id: string) => state.printers.find((p) => p.id === id)?.name ?? id.slice(0, 8);
    const printerOptions = state.printers.map((p) => ({ value: p.id, label: p.name }));
    const fail = (caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message });

    const open = (entry: VirtualPrinterView | null) => {
        if (entry && editing === entry.id) return setEditing(null);
        setDraft(entry ? { name: entry.name, printerId: entry.gone ? (state.printers[0]?.id ?? "") : entry.printerId, copies: entry.copies } : { name: "", printerId: state.printers[0]?.id ?? "", copies: 1 });
        setEditing(entry ? entry.id : "new");
    };
    const name = draft.name.trim();
    const original = editing && editing !== "new" ? virtual.find((v) => v.id === editing) : undefined;
    const unchanged = !!original && !original.derived && original.name === name && original.printerId === draft.printerId && original.copies === draft.copies;
    const canSave = name.length > 0 && name.length <= NAME_MAX && state.printers.some((p) => p.id === draft.printerId) && !unchanged && !pending;

    const save = () => {
        if (!canSave) return;
        const id = editing && editing !== "new" ? editing : undefined;
        const before = state.virtual;
        const entry = { id: id ?? `pending:${Date.now()}`, name, printerId: draft.printerId, copies: draft.copies, derived: false, offline: false, gone: false };
        setState((s) => (s ? { ...s, virtual: id ? (s.virtual ?? []).map((v) => (v.id === id ? { ...v, ...entry } : v)) : [...(s.virtual ?? []), entry] } : s));
        setPending(true);
        unwrap(() => saveVirtualPrinterAction({ venueId, id, name, printerId: draft.printerId, copies: draft.copies }), t("errors.saveFailed"))
            .then(() => {
                setEditing(null);
                reload();
            })
            .catch((caught: Error) => {
                setState((s) => (s ? { ...s, virtual: before } : s));
                fail(caught);
            })
            .finally(() => setPending(false));
    };
    const remove = (entry: VirtualPrinterView) => {
        const before = state;
        setState((s) => {
            if (!s) return s;
            const physical = s.printers.some((p) => p.id === entry.id);
            // One saved over a printer of the same id goes back to standing for it; one the venue made stops being a target.
            const rest = (s.virtual ?? []).filter((v) => v.id !== entry.id);
            const printer = s.printers.find((p) => p.id === entry.id);
            const virtual = physical && printer ? [...rest, { id: printer.id, name: printer.name, printerId: printer.id, copies: 1, derived: true, offline: entry.offline, gone: false }] : rest;
            const stations = physical ? s.stations : Object.fromEntries(Object.entries(s.stations).filter(([, target]) => target !== entry.id));
            return { ...s, virtual, stations };
        });
        if (editing === entry.id) setEditing(null);
        unwrap(() => removeVirtualPrinterAction({ venueId, virtualId: entry.id }), t("errors.saveFailed"))
            .then(reload)
            .catch((caught: Error) => {
                setState(before);
                fail(caught);
            });
    };
    const test = (entry: VirtualPrinterView) => {
        setTesting(entry.id);
        unwrap(() => printVirtualTestPageAction({ venueId, virtualId: entry.id }), t("print.slip.failed"))
            .then((answer) => {
                window.dispatchEvent(new Event(PRINT_NOW_EVENT));
                const printed = answer.printed;
                toast.show({ title: printed === "printed" ? t("print.test.sent") : printed === "backup" ? t("print.virtual.testBackup") : printed === "noDrawer" ? t("print.slip.failed") : t(`print.slip.${printed}`) });
            })
            .catch((caught: Error) => toast.show({ title: t("print.slip.failed"), body: caught.message }))
            .finally(() => setTesting(null));
    };
    const reassign = () => {
        if (!from || !to || from === to || pending) return;
        setPending(true);
        unwrap(() => reassignPrinterAction({ venueId, from, to }), t("errors.saveFailed"))
            .then((answer) => {
                toast.show({ title: answer.moved > 0 ? t("print.virtual.moved", { count: answer.moved, name: printerName(to) }) : t("print.virtual.movedNone", { name: printerName(from) }) });
                setFrom("");
                setTo("");
                reload();
            })
            .catch(fail)
            .finally(() => setPending(false));
    };

    const status = (entry: VirtualPrinterView) => {
        if (entry.gone) return <span className="shrink-0 rounded bg-danger-soft px-1.5 py-0.5 text-xs text-danger-ink">{t("print.virtual.gone")}</span>;
        if (entry.offline) return <span className="shrink-0 rounded bg-warning-soft px-1.5 py-0.5 text-xs text-warning-ink" title={t("print.virtual.offlineHint")}>{t("print.virtual.offline")}</span>;
        return null;
    };
    const form = (
        <div className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3">
            <span className="text-sm font-medium">{editing === "new" ? t("print.virtual.addTitle") : t("print.virtual.editTitle")}</span>
            <label className="flex min-w-0 flex-col gap-1 text-sm">
                <span>
                    {t("print.virtual.name")} <span aria-hidden>*</span>
                </span>
                <Input value={draft.name} maxLength={NAME_MAX} placeholder={t("print.virtual.namePlaceholder")} onChange={(e) => setDraft({ ...draft, name: e.target.value })} aria-required />
            </label>
            <div className="flex min-w-0 flex-wrap gap-3">
                <label className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-sm">
                    <span>{t("print.virtual.printer")}</span>
                    <Select value={draft.printerId} onValueChange={(value) => setDraft({ ...draft, printerId: value })} options={printerOptions} />
                </label>
                <label className="flex min-w-0 basis-28 flex-col gap-1 text-sm">
                    <span>{t("print.virtual.copies")}</span>
                    <Select value={String(draft.copies)} onValueChange={(value) => setDraft({ ...draft, copies: Number(value) })} options={COPIES.map((n) => ({ value: String(n), label: String(n) }))} />
                </label>
            </div>
            <div className="flex min-w-0 flex-wrap justify-end gap-2">
                <Button type="button" className={TOUCH} variant="ghost" onClick={() => setEditing(null)}>
                    {t("print.printers.cancel")}
                </Button>
                <Button type="button" className={TOUCH} disabled={!canSave} aria-disabled={!canSave} onClick={save}>
                    {t("print.virtual.save")}
                </Button>
            </div>
        </div>
    );

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <span className="text-sm font-medium">{t("print.virtual.title")}</span>
            <span className={HINT}>{t("print.virtual.hint")}</span>
            {virtual.map((entry) => (
                <div key={entry.id} className="flex min-w-0 flex-col gap-2">
                    <div className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border px-3 py-1.5 ${TOUCH_ROW}`}>
                        <span className="flex min-w-0 flex-1 basis-40 flex-col">
                            <span className="flex min-w-0 items-center gap-2">
                                <span className="truncate text-sm" title={entry.name}>
                                    {entry.name}
                                </span>
                                {status(entry)}
                            </span>
                            <span className="truncate text-xs text-muted-foreground" title={printerName(entry.printerId)}>
                                {entry.derived ? t("print.virtual.itself") : t("print.virtual.on", { name: printerName(entry.printerId) })}
                                {entry.copies > 1 ? ` - ${t("print.virtual.copiesCount", { count: entry.copies })}` : ""}
                            </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                            <Button
                                type="button"
                                className={TOUCH}
                                variant="outline"
                                disabled={testing === entry.id || entry.gone}
                                aria-disabled={testing === entry.id || entry.gone}
                                aria-label={t("print.virtual.test", { name: entry.name })}
                                title={entry.gone ? t("print.virtual.goneHint") : t("print.virtual.test", { name: entry.name })}
                                onClick={() => test(entry)}
                            >
                                <Printer aria-hidden /> {t("print.test.short")}
                            </Button>
                            <Button type="button" className={TOUCH} variant="ghost" size="icon" aria-label={t("print.virtual.edit", { name: entry.name })} title={t("print.virtual.edit", { name: entry.name })} aria-expanded={editing === entry.id} onClick={() => open(entry)}>
                                <Pencil aria-hidden />
                            </Button>
                            {entry.derived ? null : (
                                <Button type="button" className={TOUCH} variant="ghost" size="icon" aria-label={t("print.virtual.remove", { name: entry.name })} title={t("print.virtual.remove", { name: entry.name })} onClick={() => remove(entry)}>
                                    <Trash2 aria-hidden />
                                </Button>
                            )}
                        </span>
                    </div>
                    {editing === entry.id ? form : null}
                </div>
            ))}
            {editing === "new" ? (
                form
            ) : (
                <div className="flex min-w-0">
                    <Button type="button" className={TOUCH} variant="outline" onClick={() => open(null)}>
                        <Plus aria-hidden /> {t("print.virtual.add")}
                    </Button>
                </div>
            )}
            {state.printers.length > 1 ? (
                <div className="flex min-w-0 flex-col gap-2 pt-2">
                    <span className="text-sm font-medium">{t("print.virtual.reassignTitle")}</span>
                    <span className={HINT}>{t("print.virtual.reassignHint")}</span>
                    <div className="flex min-w-0 flex-wrap items-end gap-3">
                        <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
                            <span>{t("print.virtual.from")}</span>
                            <Select value={from} placeholder={t("print.virtual.pick")} onValueChange={setFrom} options={printerOptions} />
                        </label>
                        <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
                            <span>{t("print.virtual.to")}</span>
                            <Select value={to} placeholder={t("print.virtual.pick")} onValueChange={setTo} options={printerOptions.filter((p) => p.value !== from)} />
                        </label>
                        <Button type="button" className={TOUCH} variant="outline" disabled={!from || !to || from === to || pending} aria-disabled={!from || !to || from === to || pending} onClick={reassign}>
                            <ArrowRightLeft aria-hidden /> {t("print.virtual.reassign")}
                        </Button>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
