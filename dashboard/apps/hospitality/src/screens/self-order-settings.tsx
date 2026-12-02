"use client";

/**
 * Ordering from the table, in a venue's settings: whether guests can order
 * from their table's QR (only with the digital menu on), whether a waiter's OK
 * comes first, and each table's own QR - printed a room at a time as one sheet,
 * and replaced one table at a time when a printed code must stop working.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Printer, RefreshCw } from "lucide-react";
import { hostUi } from "@polaris/app-host/client";
import { Button, Select, Skeleton, Switch, useToast } from "@polaris/ui";
import type { SelfOrderSettings } from "../lib/self-order";
import { changeTableLinkAction, readSelfOrderAction, setSelfOrderAction } from "../actions/self-order";
import { unwrap, useHospitalityT } from "./i18n";
import { useHospitalityLive } from "./live-client";
import { HINT, TOUCH, TOUCH_TALL } from "./touch";

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** One sheet with every table's QR of a room, printed from its own window so nothing of the dashboard comes along. */
export function tableSheet(venue: string, room: string, tables: ReadonlyArray<{ name: string; svg: string }>, scan: string): string {
    const cards = tables.map((x) => `<div class="card"><h2>${escape(x.name)}</h2>${x.svg}<p>${escape(scan)}</p></div>`).join("");
    return (
        `<!doctype html><html><head><meta charset="utf-8"><title>${escape(venue)} - ${escape(room)}</title><style>` +
        "body{font-family:system-ui,sans-serif;margin:12mm}h1{font-size:18px;margin:0 0 8mm}" +
        ".grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8mm}.card{border:1px dashed #999;padding:6mm;text-align:center;break-inside:avoid}" +
        ".card h2{font-size:20px;margin:0 0 3mm}.card svg{width:45mm;height:45mm}.card p{font-size:12px;margin:3mm 0 0}" +
        `</style></head><body><h1>${escape(venue)} - ${escape(room)}</h1><div class="grid">${cards}</div></body></html>`
    );
}

export function SelfOrderPanel(props: { venueId: string; venueName: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const QRCodeSVG = hostUi.qrCode?.QRCodeSVG;
    const sheet = useRef<HTMLDivElement>(null);
    const [settings, setSettings] = useState<SelfOrderSettings | null>(null);
    const [failed, setFailed] = useState(false);
    const [pending, setPending] = useState(false);
    const [roomId, setRoomId] = useState<string>("");
    const [confirming, setConfirming] = useState<string | null>(null);
    const fail = (caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message });

    const load = useCallback(() => {
        unwrap(() => readSelfOrderAction({ venueId: props.venueId }), t("selfOrder.loadFailed"))
            .then((answer) => {
                setSettings(answer.settings);
                setFailed(false);
            })
            .catch(() => setFailed(true));
    }, [props.venueId, t]);
    useEffect(load, [load]);
    // Turning the digital menu on or off above changes what this section offers.
    useHospitalityLive(props.venueId, load, ["menu"]);

    const save = (change: { enabled?: boolean; approval?: boolean }) => {
        setPending(true);
        unwrap(() => setSelfOrderAction({ venueId: props.venueId, ...change }), t("errors.saveFailed"))
            .then((answer) => setSettings(answer.settings))
            .catch(fail)
            .finally(() => setPending(false));
    };

    const change = (tableId: string, name: string) => {
        setPending(true);
        unwrap(() => changeTableLinkAction({ venueId: props.venueId, tableId }), t("errors.saveFailed"))
            .then(() => {
                setConfirming(null);
                toast.show({ title: t("selfOrder.changedTable", { name }) });
                load();
            })
            .catch(fail)
            .finally(() => setPending(false));
    };

    const room = settings?.rooms.find((r) => r.id === roomId) ?? settings?.rooms[0] ?? null;

    const print = () => {
        if (!room || !sheet.current) return;
        const tables = room.tables.flatMap((x) => {
            const svg = sheet.current?.querySelector(`[data-table-qr="${x.id}"] svg`)?.outerHTML;
            return svg ? [{ name: t("selfOrder.tableLabel", { name: x.name }), svg }] : [];
        });
        const page = window.open("", "_blank", "width=800,height=1000");
        if (!page) return;
        page.document.write(tableSheet(props.venueName, room.name, tables, t("selfOrder.scan")));
        page.document.close();
        page.focus();
        page.print();
    };

    return (
        <fieldset className="flex min-w-0 flex-col gap-3 border-t border-border pt-4" data-self-order>
            <legend className="mb-1 text-sm font-semibold">{t("selfOrder.title")}</legend>
            <p className={HINT}>{t("selfOrder.hint")}</p>
            {failed ? (
                <p role="alert" className="text-sm text-danger">{t("selfOrder.loadFailed")}</p>
            ) : settings === null ? (
                <Skeleton className={`h-8 ${TOUCH_TALL}`} />
            ) : (
                <>
                    <label className={`flex min-h-8 items-center justify-between gap-3 text-sm ${TOUCH_TALL}`}>
                        <span className="min-w-0">
                            <span className="block font-medium">{t("selfOrder.enable")}</span>
                            <span className="block text-muted-foreground">
                                {!settings.menuEnabled ? t("selfOrder.needsMenuHint") : settings.enabled ? t("selfOrder.enableOn") : t("selfOrder.enableOff")}
                            </span>
                        </span>
                        <Switch checked={settings.enabled && settings.menuEnabled} disabled={pending || !settings.menuEnabled} onChange={(enabled) => save({ enabled })} aria-label={t("selfOrder.enable")} />
                    </label>
                    <label className={`flex min-h-8 items-center justify-between gap-3 text-sm ${TOUCH_TALL}`}>
                        <span className="min-w-0">
                            <span className="block font-medium">{t("selfOrder.approval")}</span>
                            <span className="block text-muted-foreground">{settings.approval ? t("selfOrder.approvalOn") : t("selfOrder.approvalOff")}</span>
                        </span>
                        <Switch checked={settings.approval} disabled={pending} onChange={(approval) => save({ approval })} aria-label={t("selfOrder.approval")} />
                    </label>
                    <p className={HINT}>{t("selfOrder.kioskHint")}</p>
                    {settings.enabled && settings.menuEnabled && room ? (
                        <div className="flex min-w-0 flex-col gap-3">
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <span className="text-sm font-medium">{t("selfOrder.tables")}</span>
                                {settings.rooms.length > 1 ? (
                                    <Select aria-label={t("selfOrder.room")} value={room.id} onValueChange={setRoomId} options={settings.rooms.map((r) => ({ value: r.id, label: r.name }))} />
                                ) : null}
                                <Button type="button" variant="outline" className={`ms-auto ${TOUCH}`} disabled={!QRCodeSVG || room.tables.length === 0} onClick={print}>
                                    <Printer aria-hidden /> {t("selfOrder.printRoom")}
                                </Button>
                            </div>
                            {room.tables.length === 0 ? (
                                <p className="text-sm text-muted-foreground">{t("selfOrder.noTables")}</p>
                            ) : (
                                <div ref={sheet} className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3">
                                    {room.tables.map((x) => (
                                        <div key={x.id} data-table-qr={x.id} className="flex min-w-0 flex-col items-center gap-2 rounded-lg border p-2">
                                            <span className="max-w-full truncate text-sm font-medium" title={x.name}>{t("selfOrder.tableLabel", { name: x.name })}</span>
                                            <div className="rounded bg-white p-1" role="img" aria-label={t("selfOrder.tableQr", { name: x.name })}>
                                                {QRCodeSVG ? <QRCodeSVG value={x.link} size={96} /> : <Skeleton className="size-24" />}
                                            </div>
                                            {confirming === x.id ? (
                                                <div className="flex min-w-0 flex-col gap-1" role="alert">
                                                    <p className="text-xs">{t("selfOrder.changeTableConfirm", { name: x.name })}</p>
                                                    <div className="flex min-w-0 flex-wrap gap-1">
                                                        <Button type="button" variant="danger" size="sm" className={TOUCH} disabled={pending} onClick={() => change(x.id, x.name)}>
                                                            {t("selfOrder.changeTable")}
                                                        </Button>
                                                        <Button type="button" variant="ghost" size="sm" className={TOUCH} onClick={() => setConfirming(null)}>
                                                            {t("actions.cancel")}
                                                        </Button>
                                                    </div>
                                                </div>
                                            ) : (
                                                <Button type="button" variant="ghost" size="sm" className={TOUCH} aria-label={t("selfOrder.changeTableFor", { name: x.name })} onClick={() => setConfirming(x.id)}>
                                                    <RefreshCw aria-hidden /> {t("selfOrder.changeTable")}
                                                </Button>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    ) : null}
                </>
            )}
        </fieldset>
    );
}
