"use client";

/**
 * Staff screen of a captive portal: issue and print vouchers, see who is online
 * and end a session, and manage the guests who registered. Opens from the
 * network's row.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { Field } from "../router-field";
import { DurationField, durationText } from "./duration-field";
import * as actions from "./portal-actions";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import type { VoucherView } from "@/lib/router/portal/service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Printer, Plus, RefreshCw, Ticket, Trash2, Users, Wifi, Ban } from "lucide-react";
import { formatCode, MAX_VOUCHER_DEVICES, takesVouchers, voucherBatchSchema, type PortalMode } from "@/lib/router/portal/schema";

type Tab = "vouchers" | "sessions" | "guests";
type Translate = ReturnType<typeof useTranslations>;

const TIME_LIMITS = [30, 60, 120, 240, 480, 1440, 4320, 10080];
const DATA_LIMITS = [null, 100, 500, 1024, 5120, 10240];
/** Days a code stays valid, as the minutes the duration field counts in. */
const VALIDITY = [1, 3, 7, 14, 30, 90].map((days) => days * 1440);

export const durationLabel = durationText;

function dataLabel(megabytes: number, t: Translate): string {
    return megabytes >= 1024
        ? t("portal.units.gb", { n: megabytes / 1024 })
        : t("portal.units.mb", { n: megabytes });
}

function bytesLabel(bytes: number): string {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index += 1;
    }
    return `${index === 0 ? value : value.toFixed(1)} ${units[index]}`;
}

/** Said only when a code takes more than the one device everybody assumes. */
const devicesLabel = (devices: number, t: Translate) =>
    devices > 1 ? t("portal.upToDevices", { count: devices }) : "";

const html = (value: string) =>
    value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A printable page of cards, one code each. The codes are from a fixed safe alphabet. */
function printVouchers(vouchers: readonly VoucherView[], network: string, t: Translate) {
    const cards = vouchers
        .map(
            (one) =>
                `<div class="card"><b>${html(network)}</b><div class="code">${html(formatCode(one.code))}</div><small>${[
                    one.limitMinutes ? durationLabel(one.limitMinutes, t) : "",
                    one.limitMegabytes ? dataLabel(one.limitMegabytes, t) : "",
                    devicesLabel(one.devices, t),
                    t("portal.validUntil", { date: new Date(one.expiresAt).toLocaleDateString() })
                ]
                    .filter(Boolean)
                    .map(html)
                    .join(" - ")}</small></div>`
        )
        .join("");
    const win = window.open("", "_blank");
    if (!win) return false;
    win.document.write(
        `<!DOCTYPE html><title>${html(network)}</title><style>body{font:13px system-ui;margin:12px}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.card{border:1px dashed #666;padding:10px;break-inside:avoid}.code{font:600 18px ui-monospace,monospace;margin:6px 0;letter-spacing:.05em}</style><div class="grid">${cards}</div>`
    );
    win.document.close();
    win.focus();
    win.print();
    return true;
}

export function PortalDialog({
    routerId,
    networkId,
    networkName,
    mode,
    firstTab,
    onClose
}: {
    routerId: string;
    networkId: string;
    networkName: string;
    mode: PortalMode;
    /** The tab it opens on; the first one it has when that one does not exist. */
    firstTab?: Tab;
    onClose: () => void;
}) {
    const t = useTranslations("router");
    const [confirm, confirmElement] = useConfirm();
    const ref = { r: routerId, n: networkId };
    const read = useVpnRead(
        `router:portal:${routerId}:${networkId}`,
        () => actions.readPortalAction(ref),
        t("errors.generic")
    );
    const tabs: Tab[] = [
        ...(takesVouchers({ mode }) ? (["vouchers"] as const) : []),
        "sessions",
        // Every mode has them: an account signs in on a code-only network too.
        "guests"
    ];
    const [tab, setTab] = useState<Tab>(firstTab && tabs.includes(firstTab) ? firstTab : tabs[0]!);
    const [count, setCount] = useState("10");
    const [minutes, setMinutes] = useState<number | null>(null);
    const [megabytes, setMegabytes] = useState<number | null>(null);
    const [devices, setDevices] = useState("1");
    const [validity, setValidity] = useState(7 * 1440);
    const [label, setLabel] = useState("");
    // When the codes start working, as typed (this browser's time zone); empty is at once.
    const [startsAt, setStartsAt] = useState("");
    const sources = useVpnRead(
        "router:portal:slot-sources",
        () => actions.slotSourcesAction(),
        t("errors.generic")
    );
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [fresh, setFresh] = useState<VoucherView[]>([]);

    const batch = voucherBatchSchema.safeParse({
        ...ref,
        count: Number(count.replace(/\D/g, "")) || 0,
        limitMinutes: minutes,
        limitMegabytes: megabytes,
        devices: Number(devices.replace(/\D/g, "")) || 0,
        validDays: Math.ceil(validity / 1440),
        startsAt: startsAt ? new Date(startsAt).toISOString() : null,
        label
    });

    async function run(task: () => Promise<{ error?: string }>) {
        setBusy(true);
        setNotice(null);
        try {
            const answer = await task();
            if (answer.error !== undefined) setNotice(answer.error);
            else read.reload();
        } finally {
            setBusy(false);
        }
    }

    async function issue() {
        if (!batch.success || busy) return;
        setBusy(true);
        setNotice(null);
        try {
            const answer = await actions.issueVouchersAction(batch.data);
            if (answer.error !== undefined) return setNotice(answer.error);
            setFresh(answer.vouchers);
            read.reload();
        } finally {
            setBusy(false);
        }
    }

    async function issueFrom(source: string) {
        if (busy) return;
        setBusy(true);
        setNotice(null);
        try {
            const answer = await actions.issueSlotVouchersAction({ ...ref, source });
            if (answer.error !== undefined) return setNotice(answer.error);
            setFresh(answer.vouchers);
            setNotice(t("portal.slotsMade", { count: answer.vouchers.length }));
            read.reload();
        } finally {
            setBusy(false);
        }
    }

    async function ask(title: string, description: string, label: string): Promise<boolean> {
        return confirm({ title, description, confirmLabel: label, danger: true });
    }

    const data = read.data;
    const statusTone = { scheduled: "neutral", unused: "success", used: "primary", expired: "neutral", revoked: "danger" } as const;

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent className="max-h-[90vh] overflow-y-auto overscroll-contain sm:max-w-2xl">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("portal.title", { name: networkName })}</ui.DialogTitle>
                    <ui.DialogDescription>{t("portal.body")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                        {tabs.map((one) => (
                            <ui.Button
                                key={one}
                                type="button"
                                size="sm"
                                variant={tab === one ? "secondary" : "ghost"}
                                aria-pressed={tab === one}
                                onClick={() => setTab(one)}
                            >
                                {one === "vouchers" ? <Ticket aria-hidden /> : one === "sessions" ? <Wifi aria-hidden /> : <Users aria-hidden />}
                                {t(`portal.tabs.${one}`)}
                            </ui.Button>
                        ))}
                        <ui.Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="ms-auto"
                            onClick={() => read.reload()}
                        >
                            <RefreshCw aria-hidden />
                            {t("refresh")}
                        </ui.Button>
                    </div>
                    {notice ? <p role="alert" className="text-xs text-danger">{notice}</p> : null}
                    {read.error ? <p role="alert" className="text-xs text-danger">{read.error}</p> : null}

                    {tab === "vouchers" ? (
                        <div className="flex min-w-0 flex-col gap-3">
                            <form
                                className="grid min-w-0 grid-cols-1 gap-4 rounded-md border border-border bg-background p-4 sm:grid-cols-3"
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    void issue();
                                }}
                            >
                                <Field id="vc-count" label={`${t("portal.count")} *`}>
                                    <ui.Input
                                        id="vc-count"
                                        inputMode="numeric"
                                        value={count}
                                        onChange={(event) => setCount(event.target.value)}
                                    />
                                </Field>
                                <DurationField
                                    id="vc-time"
                                    label={t("portal.timeLimit")}
                                    error={minutes !== null && minutes < 1 ? t("portal.errors.badLength") : null}
                                    value={minutes}
                                    presets={TIME_LIMITS}
                                    allowNone
                                    onChange={setMinutes}
                                />
                                <Field id="vc-data" label={t("portal.dataLimit")}>
                                    <ui.Select
                                        id="vc-data"
                                        aria-label={t("portal.dataLimit")}
                                        value={String(megabytes)}
                                        onValueChange={(next) => setMegabytes(next === "null" ? null : Number(next))}
                                        options={DATA_LIMITS.map((one) => ({
                                            value: String(one),
                                            label: one === null ? t("portal.noLimit") : dataLabel(one, t)
                                        }))}
                                    />
                                </Field>
                                <Field
                                    id="vc-devices"
                                    label={t("portal.devices")}
                                    hint={t("portal.devicesHint")}
                                    error={
                                        !batch.success && batch.error.issues.some((one) => one.path[0] === "devices")
                                            ? t("portal.errors.badDevices", { max: MAX_VOUCHER_DEVICES })
                                            : null
                                    }
                                >
                                    <ui.Input
                                        id="vc-devices"
                                        inputMode="numeric"
                                        value={devices}
                                        onChange={(event) => setDevices(event.target.value)}
                                    />
                                </Field>
                                <DurationField
                                    id="vc-days"
                                    label={t("portal.validFor")}
                                    hint={t("portal.validForHint")}
                                    error={validity < 1440 ? t("portal.errors.badLength") : null}
                                    value={validity}
                                    presets={VALIDITY}
                                    allowNone={false}
                                    units={["d"]}
                                    onChange={(next) => setValidity(next ?? 7 * 1440)}
                                />
                                <Field id="vc-start" label={t("portal.startsAt")} hint={t("portal.startsAtHint")}>
                                    <ui.DateInput
                                        id="vc-start"
                                        mode="datetime"
                                        value={startsAt}
                                        onValueChange={setStartsAt}
                                        min={new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16)}
                                    />
                                </Field>
                                <Field id="vc-label" label={t("portal.label")} hint={t("portal.labelHint")}>
                                    <ui.Input
                                        id="vc-label"
                                        maxLength={40}
                                        value={label}
                                        onChange={(event) => setLabel(event.target.value)}
                                    />
                                </Field>
                                <div className="flex min-w-0 justify-end sm:col-span-3">
                                    <ui.Button type="submit" aria-disabled={!batch.success || busy}>
                                        <Plus aria-hidden />
                                        {t("portal.issue")}
                                    </ui.Button>
                                </div>
                            </form>
                            {(sources.data?.sources ?? []).map((one) => (
                                <div
                                    key={one.app}
                                    className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border p-2 text-sm"
                                >
                                    <span className="min-w-0 flex-1">{t("portal.slotsFrom", { name: one.name })}</span>
                                    <ui.Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void issueFrom(one.app)}>
                                        <Plus aria-hidden />
                                        {t("portal.slotsMake")}
                                    </ui.Button>
                                </div>
                            ))}
                            {fresh.length > 0 ? (
                                <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border p-2 text-sm">
                                    <span className="min-w-0 flex-1">{t("portal.issued", { count: fresh.length })}</span>
                                    <ui.Button
                                        type="button"
                                        size="sm"
                                        onClick={() => {
                                            if (!printVouchers(fresh, networkName, t)) setNotice(t("portal.popup"));
                                        }}
                                    >
                                        <Printer aria-hidden />
                                        {t("portal.print")}
                                    </ui.Button>
                                </div>
                            ) : null}
                            {data === null ? (
                                <ui.Skeleton className="h-16 w-full" />
                            ) : data.vouchers.length === 0 ? (
                                <p className="text-sm text-muted-foreground">{t("portal.noVouchers")}</p>
                            ) : (
                                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                                    {data.vouchers.map((one) => (
                                        <li key={one.id} className="flex min-w-0 flex-wrap items-center gap-2 p-2 text-sm">
                                            <span className="font-mono text-xs">{formatCode(one.code)}</span>
                                            <ui.CopyButton value={one.code} label={t("portal.code")} />
                                            <ui.Badge variant={statusTone[one.status]}>{t(`portal.status.${one.status}`)}</ui.Badge>
                                            <span className="min-w-0 truncate text-xs text-muted-foreground">
                                                {[
                                                    one.label,
                                                    one.limitMinutes ? durationLabel(one.limitMinutes, t) : "",
                                                    one.limitMegabytes ? dataLabel(one.limitMegabytes, t) : "",
                                                    devicesLabel(one.devices, t),
                                                    one.startsAt ? t("portal.startsOn", { date: new Date(one.startsAt).toLocaleString() }) : "",
                                                    t("portal.validUntil", { date: new Date(one.expiresAt).toLocaleDateString() })
                                                ]
                                                    .filter(Boolean)
                                                    .join(" - ")}
                                            </span>
                                            {one.status === "scheduled" || one.status === "unused" || one.status === "used" ? (
                                                <ui.Button
                                                    type="button"
                                                    size="sm"
                                                    variant="ghost"
                                                    className="ms-auto"
                                                    onClick={async () => {
                                                        if (!(await ask(t("portal.revokeVoucherTitle"), t("portal.revokeVoucherBody"), t("portal.revoke")))) return;
                                                        void run(() => actions.revokeVoucherAction({ id: one.id }));
                                                    }}
                                                >
                                                    <Ban aria-hidden />
                                                    {t("portal.revoke")}
                                                </ui.Button>
                                            ) : null}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    ) : null}

                    {tab === "sessions" ? (
                        data === null ? (
                            <ui.Skeleton className="h-16 w-full" />
                        ) : data.sessions === null ? (
                            <p className="text-sm text-muted-foreground">{t("portal.sessionsUnreachable")}</p>
                        ) : data.sessions.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("portal.noSessions")}</p>
                        ) : (
                            <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                                {data.sessions.map((one) => (
                                    <li key={one.id} className="flex min-w-0 flex-wrap items-center gap-2 p-2 text-sm">
                                        {one.who ? (
                                            <span className="min-w-0 truncate font-medium" title={one.who}>
                                                {one.who}
                                            </span>
                                        ) : null}
                                        {one.account ? <ui.Badge variant="primary">{t("portal.account")}</ui.Badge> : null}
                                        <span className="min-w-0 truncate font-mono text-xs" title={one.address}>{one.address}</span>
                                        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground" title={one.mac}>{one.mac}</span>
                                        <span className="text-xs text-muted-foreground">
                                            {one.uptime} - {bytesLabel(one.bytesIn + one.bytesOut)}
                                        </span>
                                        <ui.Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            className="ms-auto"
                                            onClick={async () => {
                                                if (!(await ask(t("portal.endSessionTitle"), t("portal.endSessionBody"), t("portal.endSession")))) return;
                                                void run(() => actions.revokeSessionAction({ ...ref, sessionId: one.id }));
                                            }}
                                        >
                                            <Ban aria-hidden />
                                            {t("portal.endSession")}
                                        </ui.Button>
                                    </li>
                                ))}
                            </ul>
                        )
                    ) : null}

                    {tab === "guests" ? (
                        data === null ? (
                            <ui.Skeleton className="h-16 w-full" />
                        ) : data.guests.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("portal.noGuests")}</p>
                        ) : (
                            <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                                {data.guests.map((one) => (
                                    <li key={one.id} className="flex min-w-0 flex-wrap items-center gap-2 p-2 text-sm">
                                        <span className="min-w-0 truncate font-medium" title={one.name}>{one.name}</span>
                                        <span className="min-w-0 truncate text-xs text-muted-foreground" title={one.contact}>{one.contact}</span>
                                        {one.account ? <ui.Badge variant="primary">{t("portal.account")}</ui.Badge> : null}
                                        <span className="text-xs text-muted-foreground">{new Date(one.createdAt).toLocaleString()}</span>
                                        {one.expiresAt === null ? (
                                            <span className="text-xs text-muted-foreground">{t("portal.noEnd")}</span>
                                        ) : null}
                                        {one.revoked ? <ui.Badge variant="danger">{t("portal.status.revoked")}</ui.Badge> : null}
                                        <div className="ms-auto flex gap-1">
                                            {!one.revoked ? (
                                                <ui.Button
                                                    type="button"
                                                    size="sm"
                                                    variant="ghost"
                                                    onClick={async () => {
                                                        if (!(await ask(t("portal.endGuestTitle"), t("portal.endGuestBody"), t("portal.endGuest")))) return;
                                                        void run(() => actions.revokeGuestAction({ id: one.id, forget: false }));
                                                    }}
                                                >
                                                    <Ban aria-hidden />
                                                    {t("portal.endGuest")}
                                                </ui.Button>
                                            ) : null}
                                            <ui.Button
                                                type="button"
                                                size="sm"
                                                variant="ghost"
                                                onClick={async () => {
                                                    if (!(await ask(t("portal.deleteGuestTitle"), t("portal.deleteGuestBody"), t("portal.deleteGuest")))) return;
                                                    void run(() => actions.revokeGuestAction({ id: one.id, forget: true }));
                                                }}
                                            >
                                                <Trash2 aria-hidden />
                                                {t("portal.deleteGuest")}
                                            </ui.Button>
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        )
                    ) : null}
                </div>
                {confirmElement}
                <ui.DialogFooter>
                    <ui.Button type="button" variant="ghost" size="sm" onClick={onClose}>
                        {t("portal.close")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
