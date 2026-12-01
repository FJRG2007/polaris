"use client";

/**
 * Adding or changing one ticket printer, inline in the printers panel (the
 * venue settings around it is already a dialog). The connection decides what
 * else is asked: a network printer its address, with a search of the local
 * network; a USB, serial or Bluetooth one a pick from the browser's chooser; a
 * printer installed on the computer its name, in the desktop app. A way this
 * browser cannot reach stays listed, with the reason and nothing to save.
 */

import { TOUCH, TOUCH_TALL } from "./touch";
import { Search, Usb } from "lucide-react";
import { useEffect, useState } from "react";
import * as pair from "../device-print/pair";
import { unwrap, useHospitalityT } from "./i18n";
import type { PrinterView } from "../lib/printing";
import { discoverPrintersAction } from "../actions/till";
import { reach, type Environment } from "../device-print/send";
import { Button, Input, Select, Skeleton, Switch } from "@polaris/ui";
import { BAUD_RATES, DEFAULT_BAUD, type Pairing } from "../device-print/pairings";
import { addressProblem, CODEPAGES, connectionProblem, normalizeAddress, PRINTER_TRANSPORTS, type Codepage, type CommandSet, type PrinterTransport } from "../model/print-schemas";

const PAPERS = ["80", "58", "76"] as const;

export interface PrinterDraft {
    name: string;
    transport: PrinterTransport;
    address: string;
    paper: (typeof PAPERS)[number];
    commandSet: CommandSet;
    codepage: Codepage;
    cutter: boolean;
    holder: string | null;
    deviceLabel: string | null;
}

/** What the form saves: the printer's fields, and the pairing this device keeps when it was picked here. */
export interface PrinterSave {
    readonly draft: PrinterDraft;
    readonly pairing: Pairing | null;
}

export function emptyDraft(): PrinterDraft {
    return { name: "", transport: "lan", address: "", paper: "80", commandSet: "escpos", codepage: "cp858", cutter: true, holder: null, deviceLabel: null };
}

export function draftOf(printer: PrinterView): PrinterDraft {
    const paper = (PAPERS as readonly string[]).includes(printer.paper) ? (printer.paper as PrinterDraft["paper"]) : "80";
    return {
        name: printer.name,
        transport: printer.transport ?? "lan",
        address: printer.address,
        paper,
        commandSet: printer.commandSet ?? "escpos",
        codepage: printer.codepage ?? "cp858",
        cutter: printer.cutter ?? true,
        holder: printer.holder ?? null,
        deviceLabel: printer.deviceLabel ?? null
    };
}

/** The languages a connection can carry: the print dialog takes only a page, a raw connection only commands. */
export function languagesFor(transport: PrinterTransport): CommandSet[] {
    if (transport === "system") return ["page"];
    if (transport === "desktop") return ["escpos", "star", "page"];
    return ["escpos", "star"];
}

/** The draft with its language moved to one the connection carries. */
export function fitLanguage(draft: PrinterDraft): PrinterDraft {
    const allowed = languagesFor(draft.transport);
    return allowed.includes(draft.commandSet) ? draft : { ...draft, commandSet: allowed[0]! };
}

export function PrinterForm(props: {
    venueId: string;
    initial: PrinterDraft;
    editing: boolean;
    holder: string | null;
    env: Environment;
    pending: boolean;
    onSave: (save: PrinterSave) => void;
    onCancel: () => void;
}) {
    const t = useHospitalityT();
    const [draft, setDraft] = useState<PrinterDraft>(props.initial);
    const [pairing, setPairing] = useState<Pairing | null>(null);
    const [baud, setBaud] = useState<number>(DEFAULT_BAUD);
    const [found, setFound] = useState<{ address: string; model: string | null }[] | null>(null);
    const [searching, setSearching] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    const [osPrinters, setOsPrinters] = useState<{ name: string; isDefault: boolean }[] | null>(null);
    const put = (change: Partial<PrinterDraft>) => setDraft((d) => fitLanguage({ ...d, ...change }));
    const reachable = reach(draft.transport, props.env);
    const local = draft.transport !== "lan";
    // A printer picked here belongs to this device; one edited without picking it again keeps the device it was on.
    const kept = draft.transport === props.initial.transport ? draft.holder : null;
    const holderNow = !local ? null : pairing ? props.holder : (kept ?? (draft.transport === "system" ? props.holder : null));
    const problem = connectionProblem({ ...draft, address: normalizeAddress(draft.address), holder: holderNow });
    const needsPick = (draft.transport === "usb" || draft.transport === "serial" || draft.transport === "bluetooth") && !pairing && !(draft.transport === props.initial.transport && draft.holder);
    const desktopMissing = draft.transport === "desktop" && !pairing && !(draft.transport === props.initial.transport && draft.holder);
    const ready = draft.name.trim() !== "" && problem === null && reachable === "ok" && !needsPick && !desktopMissing && !props.pending;

    useEffect(() => {
        if (draft.transport !== "desktop" || !props.env.desktop) return;
        let live = true;
        props.env.desktop
            .list()
            .then((list) => live && setOsPrinters(list))
            .catch(() => live && setOsPrinters([]));
        return () => {
            live = false;
        };
    }, [draft.transport, props.env.desktop]);

    const choose = (transport: PrinterTransport) => {
        setPairing(null);
        setNote(null);
        setFound(null);
        put({ transport, commandSet: transport === "system" ? "page" : draft.commandSet === "page" && transport !== "desktop" ? "escpos" : draft.commandSet });
    };

    const search = () => {
        setSearching(true);
        setNote(null);
        unwrap(() => discoverPrintersAction({ venueId: props.venueId }), t("print.connect.searchFailed"))
            .then((answer) => {
                setFound(answer.found);
                if (answer.found.length === 0) setNote(t("print.connect.noneFound"));
            })
            .catch(() => setNote(t("print.connect.searchFailed")))
            .finally(() => setSearching(false));
    };

    const pick = () => {
        setNote(null);
        const env = props.env;
        const picking =
            draft.transport === "usb" && env.usb
                ? pair.pickUsb(env.usb)
                : draft.transport === "serial" && env.serial
                  ? pair.pickSerial(env.serial, baud)
                  : draft.transport === "bluetooth" && env.bluetooth
                    ? pair.pickBluetooth(env.bluetooth)
                    : Promise.resolve(null);
        picking
            .then((picked) => {
                if (!picked) return;
                setPairing(picked.pairing);
                put({ deviceLabel: picked.label, commandSet: picked.commandSet, ...(picked.paper ? { paper: picked.paper } : {}), name: draft.name.trim() === "" ? picked.label.slice(0, 60) : draft.name });
            })
            .catch((caught: Error) => setNote(t("print.connect.pickFailed", { reason: caught.message })));
    };

    const pickOs = (name: string) => {
        setPairing({ transport: "desktop", osPrinter: name });
        put({ deviceLabel: name.slice(0, 120), name: draft.name.trim() === "" ? name.slice(0, 60) : draft.name });
    };

    const save = () => {
        if (!ready) return;
        const serialPairing = pairing?.transport === "serial" ? { ...pairing, baudRate: baud } : pairing;
        const systemPairing: Pairing | null = draft.transport === "system" ? { transport: "system" } : serialPairing;
        props.onSave({ draft: { ...draft, name: draft.name.trim(), address: normalizeAddress(draft.address), holder: holderNow }, pairing: systemPairing });
    };

    const languages = languagesFor(draft.transport);
    const addressIssue = draft.transport === "lan" ? addressProblem(draft.address) : null;
    const hint =
        draft.transport === "lan"
            ? t("print.connect.lanHint")
            : draft.transport === "usb"
              ? t("print.connect.usbHint")
              : draft.transport === "serial"
                ? t("print.connect.serialHint")
                : draft.transport === "bluetooth"
                  ? t("print.connect.bluetoothHint")
                  : draft.transport === "system"
                    ? t("print.connect.systemHint")
                    : t("print.connect.desktopHint");

    return (
        <div data-printer-form className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3">
            <span className="text-sm font-semibold">{props.editing ? t("print.printers.editTitle") : t("print.printers.addTitle")}</span>
            <label className="flex min-w-0 flex-col gap-1 text-sm">
                <span>{t("print.printers.name")} *</span>
                <Input value={draft.name} maxLength={60} onChange={(e) => put({ name: e.target.value })} aria-required />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-sm">
                <span>{t("print.printers.connection")}</span>
                <Select
                    value={draft.transport}
                    onValueChange={(value) => choose(value as PrinterTransport)}
                    options={PRINTER_TRANSPORTS.map((transport) => ({ value: transport, label: t(`print.transports.${transport}`) }))}
                />
            </label>
            <p className="text-xs text-muted-foreground">{hint}</p>
            {reachable !== "ok" ? (
                <p role="status" className="text-sm text-danger">
                    {t(`print.connect.${reachable}`)}
                </p>
            ) : null}
            {draft.transport === "lan" ? (
                <div className="flex min-w-0 flex-col gap-2">
                    <div className="flex min-w-0 flex-wrap items-end gap-2">
                        <label className="flex min-w-40 flex-1 basis-40 flex-col gap-1 text-sm">
                            <span>{t("print.printers.address")} *</span>
                            <Input
                                value={draft.address}
                                inputMode="decimal"
                                placeholder="192.168.1.50"
                                maxLength={15}
                                onChange={(e) => put({ address: e.target.value })}
                                aria-required
                                aria-invalid={addressIssue === "invalid"}
                                aria-describedby={addressIssue === "invalid" ? "printer-address-hint" : undefined}
                            />
                        </label>
                        <Button type="button" className={TOUCH} variant="outline" disabled={searching} aria-disabled={searching} onClick={search}>
                            <Search aria-hidden /> {searching ? t("print.connect.searching") : t("print.connect.search")}
                        </Button>
                    </div>
                    {addressIssue === "invalid" ? (
                        <span id="printer-address-hint" className="text-xs text-danger">
                            {t("print.printers.addressInvalid")}
                        </span>
                    ) : null}
                    {searching ? <Skeleton className="h-9" /> : null}
                    {found && found.length > 0 ? (
                        <div className="flex min-w-0 flex-wrap gap-2">
                            {found.map((printer) => (
                                <Button
                                    key={printer.address}
                                    type="button"
                                    className={`${TOUCH} min-w-0`}
                                    variant={draft.address === printer.address ? "default" : "outline"}
                                    onClick={() => put({ address: printer.address, name: draft.name.trim() === "" ? (printer.model ?? printer.address).slice(0, 60) : draft.name })}
                                >
                                    <span className="truncate">{printer.model ? t("print.connect.found", { model: printer.model, address: printer.address }) : t("print.connect.foundAddress", { address: printer.address })}</span>
                                </Button>
                            ))}
                        </div>
                    ) : null}
                </div>
            ) : null}
            {(draft.transport === "usb" || draft.transport === "serial" || draft.transport === "bluetooth") && reachable === "ok" ? (
                <div className="flex min-w-0 flex-wrap items-end gap-2">
                    {draft.transport === "serial" ? (
                        <label className="flex w-36 flex-col gap-1 text-sm">
                            <span>{t("print.connect.baud")}</span>
                            <Select value={String(baud)} onValueChange={(value) => setBaud(Number(value))} options={BAUD_RATES.map((rate) => ({ value: String(rate), label: String(rate) }))} />
                        </label>
                    ) : null}
                    <Button type="button" className={TOUCH} variant="outline" onClick={pick}>
                        <Usb aria-hidden /> {pairing || draft.deviceLabel ? t("print.connect.chooseAgain") : t("print.connect.choose")}
                    </Button>
                    {draft.deviceLabel && (pairing || draft.transport === props.initial.transport) ? (
                        <span className="min-w-0 truncate text-sm" title={draft.deviceLabel}>
                            {t("print.connect.chosen", { label: draft.deviceLabel })}
                        </span>
                    ) : null}
                </div>
            ) : null}
            {draft.transport === "desktop" && reachable === "ok" ? (
                osPrinters === null ? (
                    <Skeleton className="h-9" />
                ) : osPrinters.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("print.connect.osNone")}</p>
                ) : (
                    <label className="flex min-w-0 flex-col gap-1 text-sm">
                        <span>{t("print.connect.osPrinter")} *</span>
                        <Select
                            value={pairing?.transport === "desktop" ? pairing.osPrinter : (draft.deviceLabel ?? "")}
                            onValueChange={pickOs}
                            options={osPrinters.map((printer) => ({ value: printer.name, label: printer.name }))}
                        />
                    </label>
                )
            ) : null}
            {note ? (
                <p role="status" className="text-sm text-muted-foreground">
                    {note}
                </p>
            ) : null}
            <div className="flex min-w-0 flex-wrap items-end gap-2">
                <label className="flex w-28 flex-col gap-1 text-sm">
                    <span>{t("print.printers.paper")}</span>
                    <Select value={draft.paper} onValueChange={(value) => put({ paper: value as PrinterDraft["paper"] })} options={PAPERS.map((mm) => ({ value: mm, label: t("print.printers.paperMm", { mm }) }))} />
                </label>
                {languages.length > 1 ? (
                    <label className="flex min-w-48 flex-1 basis-48 flex-col gap-1 text-sm">
                        <span>{t("print.printers.language")}</span>
                        <Select value={draft.commandSet} onValueChange={(value) => put({ commandSet: value as CommandSet })} options={languages.map((set) => ({ value: set, label: t(`print.languages.${set}`) }))} />
                    </label>
                ) : null}
                {draft.commandSet !== "page" ? (
                    <label className="flex min-w-48 flex-1 basis-48 flex-col gap-1 text-sm">
                        <span>{t("print.printers.codepage")}</span>
                        <Select value={draft.codepage} onValueChange={(value) => put({ codepage: value as Codepage })} options={CODEPAGES.map((page) => ({ value: page, label: t(`print.codepages.${page}`) }))} />
                    </label>
                ) : null}
            </div>
            {draft.commandSet !== "page" ? (
                <label className={`flex min-h-8 items-center justify-between gap-3 text-sm ${TOUCH_TALL}`}>
                    <span className="flex min-w-0 flex-col">
                        <span>{t("print.printers.cutter")}</span>
                        <span className="text-xs text-muted-foreground">{t("print.printers.cutterHint")}</span>
                    </span>
                    <Switch checked={draft.cutter} onChange={(value: boolean) => put({ cutter: value })} aria-label={t("print.printers.cutter")} />
                </label>
            ) : null}
            <div className="flex min-w-0 flex-wrap justify-end gap-2">
                <Button type="button" className={TOUCH} variant="ghost" onClick={props.onCancel}>
                    {t("print.printers.cancel")}
                </Button>
                <Button type="button" className={TOUCH} disabled={!ready} aria-disabled={!ready} onClick={save}>
                    {t("print.printers.save")}
                </Button>
            </div>
        </div>
    );
}
