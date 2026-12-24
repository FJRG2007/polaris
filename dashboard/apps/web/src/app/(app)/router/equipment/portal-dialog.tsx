"use client";

/**
 * Staff screen of a captive portal: its table of vouchers, who is online
 * and ending a session, and manage the guests who registered. Opens from the
 * network's row.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { bytesLabel } from "./voucher-labels";
import { VoucherPanel } from "./voucher-panel";
import * as actions from "./portal-actions";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { RefreshCw, Ticket, Trash2, Users, Wifi, Ban } from "lucide-react";
import { takesVouchers, type PortalMode } from "@/lib/router/portal/schema";

type Tab = "vouchers" | "sessions" | "guests";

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
    const [notice, setNotice] = useState<string | null>(null);

    async function run(task: () => Promise<{ error?: string }>) {
        setNotice(null);
        const answer = await task();
        if (answer.error !== undefined) setNotice(answer.error);
        else read.reload();
    }

    async function ask(title: string, description: string, label: string): Promise<boolean> {
        return confirm({ title, description, confirmLabel: label, danger: true });
    }

    const data = read.data;
    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent className="max-h-[90vh] overflow-y-auto overscroll-contain sm:max-w-6xl">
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
                        <VoucherPanel
                            routerId={routerId}
                            networkId={networkId}
                            networkName={networkName}
                        />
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
