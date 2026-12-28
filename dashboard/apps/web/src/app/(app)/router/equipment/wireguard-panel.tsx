"use client";

/**
 * The WireGuard interfaces of a RouterOS router, with each peer's last handshake
 * and traffic. The router makes and keeps the interface's private key; a device
 * added from here gets its own key pair, shown once as a config and a QR code.
 * Opening the port in the router's firewall is asked about, never assumed.
 */

import { cn, removingRow } from "@polaris/ui";
import * as ui from "@polaris/ui";
import * as reads from "../reads";
import { useEffect, useRef, useState } from "react";
import { formatBytes } from "@polaris/core";
import { ReadFailure } from "../read-failure";
import * as actions from "./wireguard-actions";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { copyText } from "@/lib/context-menu/editing";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { LISTED_ROW_FOCUS, listedRowId, useRevealListed } from "@/components/already-listed";
import { Copy, Plus, Smartphone, Trash2, UserPlus } from "lucide-react";
import { DeviceDialog, InterfaceDialog, PeerDialog } from "./wireguard-dialogs";
import {
    ageParts,
    type WireguardInterface,
    type WireguardPeer
} from "@/lib/router/equipment/wireguard";

/** How often handshakes and traffic are read while the tab is open. */
const POLL_MS = 10_000;

type Open =
    | { kind: "interface" }
    | { kind: "peer"; iface: string }
    | { kind: "device"; iface: string };

export function WireguardPanel({ routerId }: { routerId: string }) {
    const t = useTranslations("router");
    const toast = ui.useToast();
    const [confirm, confirmElement] = useConfirm();
    const read = useVpnRead(
        `router:equipment:wireguard:${routerId}`,
        () => reads.readWireguardAction({ id: routerId }),
        t("errors.generic")
    );
    const [busy, setBusy] = useState(false);
    const [leaving, setLeaving] = useState<string | null>(null);
    const pending = useRef(false);
    const [open, setOpen] = useState<Open | null>(null);
    const [config, setConfig] = useState<{ text: string; address: string } | null>(null);
    const interfaces = read.data?.interfaces ?? null;
    const { reveal, onCloseAutoFocus } = useRevealListed();

    const { poll } = read;
    useEffect(() => {
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") poll();
        }, POLL_MS);
        return () => clearInterval(timer);
    }, [poll]);

    async function run(call: () => Promise<{ error?: string }>, done: string): Promise<boolean> {
        if (pending.current) return false;
        pending.current = true;
        setBusy(true);
        const answer = await call().catch(() => ({ error: t("errors.generic") }));
        pending.current = false;
        setBusy(false);
        if (answer.error !== undefined) {
            await confirm({ title: answer.error, alert: true });
            return false;
        }
        toast.show({ title: done });
        read.reload();
        return true;
    }

    async function createInterface(input: unknown) {
        if (pending.current) return;
        const port = (input as { port: number; name: string; openFirewall: boolean }).port;
        const wantsRule = (input as { openFirewall: boolean }).openFirewall;
        const yes = await confirm({
            title: t("wireguard.confirmTitle"),
            description: wantsRule
                ? t("wireguard.confirmOpen", { port })
                : t("wireguard.confirmClosed", { port }),
            confirmLabel: t("wireguard.create")
        });
        if (
            yes &&
            (await run(() => actions.createWireguardInterfaceAction(input), t("wireguard.created")))
        )
            setOpen(null);
    }

    async function removeInterface(one: WireguardInterface) {
        if (pending.current) return;
        await confirm({
            title: t("wireguard.removeTitle", { name: one.name }),
            description: t("wireguard.removeBody", { count: one.peers.length }),
            confirmLabel: t("remove"),
            danger: true,
            run: async () => {
                setLeaving(one.name);
                await run(() => actions.removeWireguardInterfaceAction({ routerId, name: one.name }), t("wireguard.removed"));
                setLeaving(null);
            }
        });
    }

    async function removePeer(peer: WireguardPeer) {
        if (pending.current) return;
        await confirm({
            title: t("wireguard.removePeerTitle", {
                name: peer.label || peer.publicKey.slice(0, 8)
            }),
            description: t("wireguard.removePeerBody"),
            confirmLabel: t("remove"),
            danger: true,
            run: async () => {
                setLeaving(peer.id);
                await run(() => actions.removeWireguardPeerAction({ routerId, id: peer.id }), t("wireguard.peerRemoved"));
                setLeaving(null);
            }
        });
    }

    async function makeDevice(input: unknown) {
        if (pending.current || config) return;
        pending.current = true;
        setBusy(true);
        const answer = await actions.addWireguardDeviceAction(input).catch(() => ({
            error: t("errors.generic") as string | undefined
        }));
        pending.current = false;
        setBusy(false);
        if (answer.error !== undefined || !("config" in answer)) {
            await confirm({ title: answer.error ?? t("errors.generic"), alert: true });
            return;
        }
        setConfig({ text: answer.config!, address: answer.address! });
        read.reload();
    }

    function closeDialog() {
        setOpen(null);
        setConfig(null);
    }

    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h3 className="text-sm font-medium">{t("wireguard.title")}</h3>
                <ui.Button
                    className="ms-auto"
                    size="sm"
                    variant="outline"
                    onClick={() => setOpen({ kind: "interface" })}
                >
                    <Plus className="size-4" aria-hidden />
                    {t("wireguard.addInterface")}
                </ui.Button>
            </div>
            <p className="text-xs text-muted-foreground">{t("wireguard.hint")}</p>
            <ReadFailure error={read.error} onRetry={read.reload} />
            {interfaces === null ? (
                read.error ? null : (
                    <ui.Skeleton className="h-16 w-full" />
                )
            ) : interfaces.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("wireguard.empty")}</p>
            ) : (
                <ul className="flex min-w-0 flex-col gap-2">
                    {interfaces.map((one) => (
                        <InterfaceCard
                            key={one.name}
                            one={one}
                            busy={busy}
                            leaving={leaving}
                            onDevice={() => setOpen({ kind: "device", iface: one.name })}
                            onPeer={() => setOpen({ kind: "peer", iface: one.name })}
                            onRemove={() => void removeInterface(one)}
                            onRemovePeer={(peer) => void removePeer(peer)}
                        />
                    ))}
                </ul>
            )}
            {open?.kind === "interface" ? (
                <InterfaceDialog
                    routerId={routerId}
                    listed={interfaces ?? []}
                    busy={busy}
                    onClose={closeDialog}
                    onShow={(existing) => {
                        reveal(interfaceRowId(existing.name));
                        closeDialog();
                    }}
                    onCloseAutoFocus={onCloseAutoFocus}
                    onSave={(input) => void createInterface(input)}
                />
            ) : null}
            {open?.kind === "peer" ? (
                <PeerDialog
                    routerId={routerId}
                    iface={open.iface}
                    listed={interfaces?.find((one) => one.name === open.iface)?.peers ?? []}
                    busy={busy}
                    onClose={closeDialog}
                    onShow={(existing) => {
                        reveal(peerRowId(existing.id));
                        closeDialog();
                    }}
                    onCloseAutoFocus={onCloseAutoFocus}
                    onSave={(input) =>
                        void run(
                            () => actions.addWireguardPeerAction(input),
                            t("wireguard.peerAdded")
                        ).then((done) => done && closeDialog())
                    }
                />
            ) : null}
            {open?.kind === "device" ? (
                <DeviceDialog
                    routerId={routerId}
                    iface={open.iface}
                    busy={busy}
                    config={config}
                    onClose={closeDialog}
                    onCreate={(input) => void makeDevice(input)}
                />
            ) : null}
            {confirmElement}
        </section>
    );
}

const interfaceRowId = (name: string) => listedRowId("wg-interface", name);
const peerRowId = (id: string) => listedRowId("wg-peer", id);

function InterfaceCard({
    one,
    busy,
    onDevice,
    onPeer,
    onRemove,
    onRemovePeer,
    leaving
}: {
    one: WireguardInterface;
    busy: boolean;
    onDevice: () => void;
    onPeer: () => void;
    onRemove: () => void;
    onRemovePeer: (peer: WireguardPeer) => void;
    /** The interface name or peer id a removal is waiting on. */
    leaving: string | null;
}) {
    const t = useTranslations("router");
    const toast = ui.useToast();
    return (
        <li
            id={interfaceRowId(one.name)}
            tabIndex={-1}
            inert={leaving === one.name || undefined}
            className={cn(
                "flex min-w-0 flex-col gap-2 rounded-md border border-border p-2",
                LISTED_ROW_FOCUS,
                leaving === one.name && removingRow
            )}
        >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="truncate text-sm font-medium" title={one.name}>
                    {one.name}
                </span>
                <ui.Badge variant={one.disabled ? "neutral" : one.running ? "success" : "warning"}>
                    {one.disabled ? t("stopped") : one.running ? t("running") : t("wireguard.idle")}
                </ui.Badge>
                <span className="font-mono text-xs text-muted-foreground">
                    {one.address ?? "-"}
                    {one.port ? ` / UDP ${one.port}` : ""}
                </span>
                <div className="ms-auto flex min-w-0 flex-wrap gap-1">
                    <ui.Button size="sm" variant="outline" onClick={onDevice} aria-disabled={busy}>
                        <Smartphone className="size-4" aria-hidden />
                        {t("wireguard.addDevice")}
                    </ui.Button>
                    <ui.Button size="sm" variant="ghost" onClick={onPeer} aria-disabled={busy}>
                        <UserPlus className="size-4" aria-hidden />
                        {t("wireguard.addPeerShort")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        aria-label={t("remove")}
                        onClick={onRemove}
                        aria-disabled={busy}
                    >
                        <Trash2 className="size-4" aria-hidden />
                    </ui.Button>
                </div>
            </div>
            {!one.portOpen && one.port ? (
                <p className="text-xs text-warning-ink">
                    {t("wireguard.portClosed", { port: one.port })}
                </p>
            ) : null}
            <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                <span className="shrink-0">{t("wireguard.publicKey")}</span>
                <code className="min-w-0 truncate" title={one.publicKey}>
                    {one.publicKey}
                </code>
                <ui.Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("wireguard.copy")}
                    onClick={() =>
                        void copyText(one.publicKey).then(
                            (copied) => copied && toast.show({ title: t("wireguard.copied") })
                        )
                    }
                >
                    <Copy className="size-4" aria-hidden />
                </ui.Button>
            </div>
            {one.peers.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("wireguard.noPeers")}</p>
            ) : (
                <div className="min-w-0 overflow-x-auto">
                    <table className="w-full min-w-[40rem] text-start text-sm">
                        <thead>
                            <tr>
                                {(["peer", "allowed", "handshake", "traffic", ""] as const).map(
                                    (key, at) => (
                                        <th key={at} className="pb-1 pe-3 font-normal">
                                            {key ? t(`wireguard.cols.${key}`) : ""}
                                        </th>
                                    )
                                )}
                            </tr>
                        </thead>
                        <tbody>
                            {one.peers.map((peer) => (
                                <tr
                                    key={peer.id}
                                    id={peerRowId(peer.id)}
                                    tabIndex={-1}
                                    inert={leaving === peer.id || undefined}
                                    className={cn(
                                        "border-t border-border align-top",
                                        LISTED_ROW_FOCUS,
                                        leaving === peer.id && removingRow
                                    )}
                                >
                                    <td className="max-w-[12rem] py-1.5 pe-3">
                                        <div className="flex min-w-0 items-center gap-1.5">
                                            <span
                                                className="truncate"
                                                title={peer.label || peer.publicKey}
                                            >
                                                {peer.label || peer.publicKey.slice(0, 12)}
                                            </span>
                                            {peer.disabled ? (
                                                <ui.Badge variant="neutral">
                                                    {t("stopped")}
                                                </ui.Badge>
                                            ) : null}
                                        </div>
                                        {peer.endpoint ? (
                                            <p className="truncate font-mono text-xs text-muted-foreground">
                                                {peer.endpoint}
                                            </p>
                                        ) : null}
                                    </td>
                                    <td
                                        className="max-w-[12rem] truncate py-1.5 pe-3 font-mono text-xs"
                                        title={peer.allowedAddress.join(", ")}
                                    >
                                        {peer.allowedAddress.join(", ")}
                                    </td>
                                    <td className="py-1.5 pe-3 whitespace-nowrap">
                                        <ui.Badge variant={peer.connected ? "success" : "neutral"}>
                                            {peer.handshakeAgo === null
                                                ? t("wireguard.never")
                                                : (() => {
                                                      const age = ageParts(peer.handshakeAgo);
                                                      return t(`wireguard.ago.${age.unit}`, {
                                                          value: age.value
                                                      });
                                                  })()}
                                        </ui.Badge>
                                    </td>
                                    <td className="py-1.5 pe-3 whitespace-nowrap text-muted-foreground">
                                        {t("wireguard.traffic", {
                                            rx: formatBytes(peer.rx),
                                            tx: formatBytes(peer.tx)
                                        })}
                                    </td>
                                    <td className="py-1.5 text-end">
                                        <ui.Button
                                            size="sm"
                                            variant="ghost"
                                            aria-label={t("remove")}
                                            aria-disabled={busy}
                                            onClick={() => onRemovePeer(peer)}
                                        >
                                            <Trash2 className="size-4" aria-hidden />
                                        </ui.Button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </li>
    );
}
