"use client";

/**
 * The dialogs of the WireGuard panel: a new interface, a peer by its public key,
 * and the device wizard that makes a key pair for a phone or laptop and shows its
 * config and QR code once. The config is held in this component's memory only and
 * is gone when the dialog closes.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { Field } from "../router-field";
import { QRCodeSVG } from "qrcode.react";
import { findListed } from "@/lib/list-entry";
import { CodeView } from "@/components/json-view";
import { AlreadyListed } from "@/components/already-listed";
import { Copy, Download } from "lucide-react";
import { copyText } from "@/lib/context-menu/editing";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    interfaceInputSchema,
    peerInputSchema,
    roadWarriorSchema,
    type WireguardInterface,
    type WireguardPeer
} from "@/lib/router/equipment/wireguard";

const digits = (text: string) => text.replace(/[^0-9]/g, "");

export function InterfaceDialog({
    routerId,
    listed,
    busy,
    onClose,
    onShow,
    onCloseAutoFocus,
    onSave
}: {
    routerId: string;
    /** The interfaces already on the router. */
    listed: readonly WireguardInterface[];
    busy: boolean;
    onClose: () => void;
    /** Closes the dialog on an interface already on the router. */
    onShow: (existing: WireguardInterface) => void;
    onCloseAutoFocus: (event: Event) => void;
    onSave: (input: unknown) => void;
}) {
    const t = useTranslations("router");
    const [name, setName] = useState(listed.some((one) => one.name === "wg0") ? "wg1" : "wg0");
    const [port, setPort] = useState("51820");
    const [address, setAddress] = useState("10.99.0.1/24");
    const [open, setOpen] = useState(true);
    const [shown, setShown] = useState(false);
    const candidate = {
        routerId,
        name,
        port: port === "" ? null : Number(port),
        address,
        openFirewall: open
    };
    const checked = interfaceInputSchema.safeParse(candidate);
    const problems = new Set(
        checked.success ? [] : checked.error.issues.map((issue) => String(issue.path[0]))
    );
    const sameName = findListed(
        listed,
        name,
        (one) => one.name,
        (value) => value.trim()
    );
    const samePort = findListed(
        listed,
        port,
        (one) => (one.port === null ? "" : String(one.port)),
        (value) => (value === "" ? "" : String(Number(value)))
    );
    const duplicate = Boolean(sameName || samePort);
    const issue = (field: string, message: string) =>
        shown && problems.has(field) ? message : undefined;
    return (
        <ui.Dialog open onOpenChange={(next) => !next && onClose()}>
            <ui.DialogContent onCloseAutoFocus={onCloseAutoFocus}>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("wireguard.addInterface")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("wireguard.interfaceBody")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <div className="grid min-w-0 grid-cols-2 gap-3">
                        <Field
                            id="wg-name"
                            label={`${t("wireguard.name")} *`}
                            error={
                                sameName ? (
                                    <AlreadyListed
                                        name={sameName.name}
                                        onShow={() => onShow(sameName)}
                                    />
                                ) : (
                                    issue("name", t("wireguard.badName"))
                                )
                            }
                        >
                            <ui.Input
                                id="wg-name"
                                value={name}
                                maxLength={15}
                                onChange={(event) => setName(event.target.value)}
                            />
                        </Field>
                        <Field
                            id="wg-port"
                            label={`${t("wireguard.port")} *`}
                            error={
                                samePort ? (
                                    <AlreadyListed
                                        name={samePort.name}
                                        onShow={() => onShow(samePort)}
                                    />
                                ) : (
                                    issue("port", t("wireguard.badPort"))
                                )
                            }
                        >
                            <ui.Input
                                id="wg-port"
                                inputMode="numeric"
                                className="font-mono"
                                value={port}
                                onChange={(event) => setPort(digits(event.target.value))}
                            />
                        </Field>
                    </div>
                    <Field
                        id="wg-address"
                        label={`${t("wireguard.address")} *`}
                        hint={t("wireguard.addressHint")}
                        error={issue("address", t("wireguard.badAddress"))}
                    >
                        <ui.Input
                            id="wg-address"
                            className="font-mono"
                            value={address}
                            onChange={(event) => setAddress(event.target.value)}
                        />
                    </Field>
                    <div className="flex min-w-0 items-center justify-between gap-3">
                        <div className="min-w-0">
                            <p className="text-sm font-medium">{t("wireguard.openPort")}</p>
                            <p className="text-xs text-muted-foreground">
                                {t("wireguard.openPortHint")}
                            </p>
                        </div>
                        <ui.Switch
                            checked={open}
                            onChange={setOpen}
                            aria-label={t("wireguard.openPort")}
                        />
                    </div>
                </div>
                <ui.DialogFooter>
                    <ui.Button variant="outline" onClick={onClose}>
                        {t("cancel")}
                    </ui.Button>
                    <ui.Button
                        aria-disabled={busy || duplicate || name.trim() === "" || port === ""}
                        onClick={() =>
                            checked.success && !duplicate ? onSave(checked.data) : setShown(true)
                        }
                    >
                        {t("wireguard.create")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

/** A peer whose public key already exists: a site, or a device that made its own key. */
export function PeerDialog({
    routerId,
    iface,
    listed,
    busy,
    onClose,
    onShow,
    onCloseAutoFocus,
    onSave
}: {
    routerId: string;
    iface: string;
    /** The peers the interface already has. */
    listed: readonly WireguardPeer[];
    busy: boolean;
    onClose: () => void;
    /** Closes the dialog on a peer the interface already has. */
    onShow: (existing: WireguardPeer) => void;
    onCloseAutoFocus: (event: Event) => void;
    onSave: (input: unknown) => void;
}) {
    const t = useTranslations("router");
    const [label, setLabel] = useState("");
    const [key, setKey] = useState("");
    const [allowed, setAllowed] = useState("");
    const [endpoint, setEndpoint] = useState("");
    const [endpointPort, setEndpointPort] = useState("");
    const [keepalive, setKeepalive] = useState("25");
    const [shown, setShown] = useState(false);
    const checked = peerInputSchema.safeParse({
        routerId,
        interface: iface,
        label,
        publicKey: key,
        allowedAddress: allowed.split(/[\s,]+/).filter(Boolean),
        endpoint: endpoint.trim() === "" ? null : endpoint,
        endpointPort: endpointPort === "" ? null : Number(endpointPort),
        keepalive: keepalive === "" ? 0 : Number(keepalive)
    });
    const problems = new Set(
        checked.success ? [] : checked.error.issues.map((issue) => String(issue.path[0]))
    );
    const repeated = findListed(
        listed,
        key,
        (one) => one.publicKey,
        (value) => value.trim()
    );
    const issue = (field: string, message: string) =>
        shown && problems.has(field) ? message : undefined;
    return (
        <ui.Dialog open onOpenChange={(next) => !next && onClose()}>
            <ui.DialogContent onCloseAutoFocus={onCloseAutoFocus}>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("wireguard.addPeer", { name: iface })}</ui.DialogTitle>
                    <ui.DialogDescription>{t("wireguard.peerBody")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <Field
                        id="peer-label"
                        label={`${t("wireguard.label")} *`}
                        error={issue("label", t("wireguard.badLabel"))}
                    >
                        <ui.Input
                            id="peer-label"
                            value={label}
                            maxLength={32}
                            onChange={(event) => setLabel(event.target.value)}
                        />
                    </Field>
                    <Field
                        id="peer-key"
                        label={`${t("wireguard.publicKey")} *`}
                        error={
                            repeated ? (
                                <AlreadyListed
                                    name={repeated.label || repeated.publicKey.slice(0, 12)}
                                    onShow={() => onShow(repeated)}
                                />
                            ) : (
                                issue("publicKey", t("wireguard.badKey"))
                            )
                        }
                    >
                        <ui.Input
                            id="peer-key"
                            className="font-mono"
                            value={key}
                            onChange={(event) => setKey(event.target.value)}
                        />
                    </Field>
                    <Field
                        id="peer-allowed"
                        label={`${t("wireguard.allowed")} *`}
                        hint={t("wireguard.allowedHint")}
                        error={issue("allowedAddress", t("wireguard.badAddress"))}
                    >
                        <ui.Input
                            id="peer-allowed"
                            className="font-mono"
                            value={allowed}
                            placeholder="10.99.0.2/32"
                            onChange={(event) => setAllowed(event.target.value)}
                        />
                    </Field>
                    <div className="grid min-w-0 grid-cols-3 gap-3">
                        <div className="col-span-2 min-w-0">
                            <Field
                                id="peer-endpoint"
                                label={t("wireguard.endpoint")}
                                error={issue("endpoint", t("wireguard.badEndpoint"))}
                            >
                                <ui.Input
                                    id="peer-endpoint"
                                    className="font-mono"
                                    value={endpoint}
                                    placeholder="vpn.example.test"
                                    onChange={(event) => setEndpoint(event.target.value)}
                                />
                            </Field>
                        </div>
                        <Field id="peer-endpoint-port" label={t("wireguard.port")}>
                            <ui.Input
                                id="peer-endpoint-port"
                                inputMode="numeric"
                                className="font-mono"
                                value={endpointPort}
                                onChange={(event) => setEndpointPort(digits(event.target.value))}
                            />
                        </Field>
                    </div>
                    <Field
                        id="peer-keepalive"
                        label={t("wireguard.keepalive")}
                        hint={t("wireguard.keepaliveHint")}
                        error={issue("keepalive", t("wireguard.badKeepalive"))}
                    >
                        <ui.Input
                            id="peer-keepalive"
                            inputMode="numeric"
                            className="font-mono"
                            value={keepalive}
                            onChange={(event) => setKeepalive(digits(event.target.value))}
                        />
                    </Field>
                </div>
                <ui.DialogFooter>
                    <ui.Button variant="outline" onClick={onClose}>
                        {t("cancel")}
                    </ui.Button>
                    <ui.Button
                        aria-disabled={
                            busy || label.trim() === "" || key.trim() === "" || Boolean(repeated)
                        }
                        onClick={() =>
                            repeated
                                ? undefined
                                : checked.success
                                  ? onSave(checked.data)
                                  : setShown(true)
                        }
                    >
                        {t("save")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

/** The road-warrior wizard: asks for little, then shows the config and QR once. */
export function DeviceDialog({
    routerId,
    iface,
    busy,
    config,
    onClose,
    onCreate
}: {
    routerId: string;
    iface: string;
    busy: boolean;
    /** The config the router's answer carried; null until the device is made. */
    config: { text: string; address: string } | null;
    onClose: () => void;
    onCreate: (input: unknown) => void;
}) {
    const t = useTranslations("router");
    const toast = ui.useToast();
    const [label, setLabel] = useState("");
    const [endpoint, setEndpoint] = useState("");
    const [full, setFull] = useState(false);
    const [dns, setDns] = useState("");
    const [shown, setShown] = useState(false);
    const checked = roadWarriorSchema.safeParse({
        routerId,
        interface: iface,
        label,
        endpoint,
        fullTunnel: full,
        dns: dns.trim() === "" ? null : dns
    });
    const problems = new Set(
        checked.success ? [] : checked.error.issues.map((issue) => String(issue.path[0]))
    );
    const issue = (field: string, message: string) =>
        shown && problems.has(field) ? message : undefined;

    function download() {
        if (!config) return;
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([config.text], { type: "text/plain" }));
        link.download = `${iface}-${label.trim().replace(/[^A-Za-z0-9_-]+/g, "-") || "device"}.conf`;
        link.click();
        URL.revokeObjectURL(link.href);
    }

    return (
        <ui.Dialog open onOpenChange={(next) => !next && onClose()}>
            <ui.DialogContent>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("wireguard.addDevice")}</ui.DialogTitle>
                    <ui.DialogDescription>
                        {config ? t("wireguard.deviceOnce") : t("wireguard.deviceBody")}
                    </ui.DialogDescription>
                </ui.DialogHeader>
                {config ? (
                    <div className="flex min-w-0 flex-col items-center gap-3">
                        <div className="rounded-md bg-white p-3">
                            <QRCodeSVG value={config.text} size={208} level="M" />
                        </div>
                        <CodeView
                            value={config.text}
                            language="ini"
                            className="max-h-40 w-full text-xs"
                            copyable={false}
                            label={t("wireguard.copy")}
                        />
                        <div className="flex min-w-0 flex-wrap justify-center gap-2">
                            <ui.Button
                                variant="outline"
                                size="sm"
                                onClick={() =>
                                    void copyText(config.text).then(
                                        (copied) =>
                                            copied && toast.show({ title: t("wireguard.copied") })
                                    )
                                }
                            >
                                <Copy className="size-4" aria-hidden />
                                {t("wireguard.copy")}
                            </ui.Button>
                            <ui.Button variant="outline" size="sm" onClick={download}>
                                <Download className="size-4" aria-hidden />
                                {t("wireguard.download")}
                            </ui.Button>
                        </div>
                    </div>
                ) : (
                    <div className="flex min-w-0 flex-col gap-3">
                        <Field
                            id="device-label"
                            label={`${t("wireguard.deviceName")} *`}
                            error={issue("label", t("wireguard.badLabel"))}
                        >
                            <ui.Input
                                id="device-label"
                                value={label}
                                maxLength={32}
                                onChange={(event) => setLabel(event.target.value)}
                            />
                        </Field>
                        <Field
                            id="device-endpoint"
                            label={`${t("wireguard.routerAddress")} *`}
                            hint={t("wireguard.routerAddressHint")}
                            error={issue("endpoint", t("wireguard.badHost"))}
                        >
                            <ui.Input
                                id="device-endpoint"
                                className="font-mono"
                                value={endpoint}
                                placeholder="vpn.example.test"
                                onChange={(event) => setEndpoint(event.target.value)}
                            />
                        </Field>
                        <div className="flex min-w-0 items-center justify-between gap-3">
                            <div className="min-w-0">
                                <p className="text-sm font-medium">{t("wireguard.fullTunnel")}</p>
                                <p className="text-xs text-muted-foreground">
                                    {t("wireguard.fullTunnelHint")}
                                </p>
                            </div>
                            <ui.Switch
                                checked={full}
                                onChange={setFull}
                                aria-label={t("wireguard.fullTunnel")}
                            />
                        </div>
                        <Field
                            id="device-dns"
                            label={t("wireguard.dns")}
                            hint={t("wireguard.dnsHint")}
                            error={issue("dns", t("wireguard.badDns"))}
                        >
                            <ui.Input
                                id="device-dns"
                                className="font-mono"
                                value={dns}
                                onChange={(event) => setDns(event.target.value)}
                            />
                        </Field>
                    </div>
                )}
                <ui.DialogFooter>
                    {config ? (
                        <ui.Button onClick={onClose}>{t("wireguard.done")}</ui.Button>
                    ) : (
                        <>
                            <ui.Button variant="outline" onClick={onClose}>
                                {t("cancel")}
                            </ui.Button>
                            <ui.Button
                                aria-disabled={
                                    busy || label.trim() === "" || endpoint.trim() === ""
                                }
                                onClick={() =>
                                    checked.success ? onCreate(checked.data) : setShown(true)
                                }
                            >
                                {t("wireguard.makeDevice")}
                            </ui.Button>
                        </>
                    )}
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
