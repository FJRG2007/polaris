"use client";

/**
 * Staff screen of a guest portal: its table of codes, who is online and ending a
 * session, the people invited and the guests who registered.
 */

import Link from "next/link";
import { useState } from "react";
import * as ui from "@polaris/ui";
import { InvitePanel } from "./invite-panel";
import { networkHref } from "../../network-links";
import { bytesLabel } from "../../../equipment/voucher-labels";
import { VoucherPanel } from "../../../equipment/voucher-panel";
import * as actions from "../../../equipment/portal-actions";
import type { InviteBlock } from "@/lib/router/portal/invite-network";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ArrowLeft, RefreshCw, Ticket, Trash2, Users, Wifi, Ban } from "lucide-react";
import { takesVouchers, type PortalMode } from "@/lib/router/portal/schema";

export type GuestTab = "vouchers" | "sessions" | "guests";

export function GuestsView({
    routerId,
    networkId,
    networkName,
    mode,
    blocked,
    firstTab
}: {
    routerId: string;
    networkId: string;
    /** Null when the router has no portal on that network any more. */
    networkName: string | null;
    mode: PortalMode | null;
    blocked: InviteBlock | null;
    /** The tab it opens on; the first one it has when that one does not exist. */
    firstTab?: GuestTab;
}) {
    const t = useTranslations("router");
    const [confirm, confirmElement] = useConfirm();
    const [leavingId, setLeavingId] = useState<string | null>(null);
    const ref = { r: routerId, n: networkId };
    const read = useVpnRead(
        `router:portal:${routerId}:${networkId}`,
        () => actions.readPortalAction(ref),
        t("errors.generic")
    );
    const tabs: GuestTab[] = [
        ...(mode && takesVouchers({ mode }) ? (["vouchers"] as const) : []),
        "sessions",
        // Every mode has them: an account signs in on a code-only network too.
        "guests"
    ];
    const [tab, setTab] = useState<GuestTab>(firstTab && tabs.includes(firstTab) ? firstTab : tabs[0]!);

    /** The tab is part of the address, so a link or a reload opens the same one. */
    function open(next: GuestTab) {
        setTab(next);
        const url = new URL(window.location.href);
        url.searchParams.set("tab", next);
        window.history.replaceState(window.history.state, "", url);
    }
    const [notice, setNotice] = useState<string | null>(null);

    async function run(task: () => Promise<{ error?: string }>) {
        setNotice(null);
        const answer = await task();
        if (answer.error !== undefined) setNotice(answer.error);
        else read.reload();
    }

    /** Access: the row stays, dimmed, and the dialog open, until the server answers. */
    async function ask(title: string, description: string, label: string, id: string, work: () => Promise<unknown>) {
        await confirm({
            title,
            description,
            confirmLabel: label,
            pendingLabel: label,
            danger: true,
            run: async () => {
                setLeavingId(id);
                await work();
                setLeavingId(null);
            }
        });
    }

    const data = read.data;
    return (
        <div className="flex min-w-0 flex-col gap-4">
            <div className="flex min-w-0 flex-col gap-1">
                <Link
                    href={networkHref(routerId, networkId)}
                    className="inline-flex w-fit max-w-full items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
                >
                    <ArrowLeft className="size-4 shrink-0" aria-hidden />
                    <span className="min-w-0 truncate">{t("portal.backToNetwork")}</span>
                </Link>
                <h2 className="min-w-0 truncate text-lg font-semibold" title={networkName ?? undefined}>
                    {t("portal.title", { name: networkName ?? "" })}
                </h2>
                <p className="text-sm text-muted-foreground">{t("portal.body")}</p>
            </div>
            {networkName === null ? <p className="text-sm text-muted-foreground">{t("portal.errors.gone")}</p> : null}
                <div className="flex min-w-0 flex-col gap-4">
                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                        {tabs.map((one) => (
                            <ui.Button
                                key={one}
                                type="button"
                                size="sm"
                                variant={tab === one ? "secondary" : "ghost"}
                                aria-pressed={tab === one}
                                onClick={() => open(one)}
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
                            networkName={networkName ?? ""}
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
                                    <li key={one.id} inert={leavingId === one.id || undefined} className={ui.cn("flex min-w-0 flex-wrap items-center gap-2 p-2 text-sm", leavingId === one.id && ui.removingRow)}>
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
                                                await ask(t("portal.endSessionTitle"), t("portal.endSessionBody"), t("portal.endSession"), one.id, () => run(() => actions.revokeSessionAction({ ...ref, sessionId: one.id })));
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
                        <InvitePanel routerId={routerId} networkId={networkId} blocked={blocked} />
                    ) : null}

                    {tab === "guests" ? (
                        data === null ? (
                            <ui.Skeleton className="h-16 w-full" />
                        ) : data.guests.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("portal.noGuests")}</p>
                        ) : (
                            <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                                {data.guests.map((one) => (
                                    <li key={one.id} inert={leavingId === one.id || undefined} className={ui.cn("flex min-w-0 flex-wrap items-center gap-2 p-2 text-sm", leavingId === one.id && ui.removingRow)}>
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
                                                        await ask(t("portal.endGuestTitle"), t("portal.endGuestBody"), t("portal.endGuest"), one.id, () => run(() => actions.revokeGuestAction({ id: one.id, forget: false })));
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
                                                    await ask(t("portal.deleteGuestTitle"), t("portal.deleteGuestBody"), t("portal.deleteGuest"), one.id, () => run(() => actions.revokeGuestAction({ id: one.id, forget: true })));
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
        </div>
    );
}
