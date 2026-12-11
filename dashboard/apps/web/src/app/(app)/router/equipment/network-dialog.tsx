"use client";

/** One network of a MikroTik router, added or edited in the draft: VLAN, subnet, role, Wi-Fi. */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { Field } from "../router-field";
import { firstHost } from "@/lib/vpn/networks";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    networkSchema,
    WIFI_PASSWORD,
    type NetworkRole,
    type RouterNetwork,
    type WifiSecurity
} from "@/lib/router/equipment/networks";

const PROBLEMS = [
    "required",
    "tooLong",
    "badText",
    "badVlan",
    "badSubnet",
    "badAddress",
    "gatewayOutside",
    "ssidTooLong"
] as const;

export function NetworkDialog({
    initial,
    ports,
    passwordKept,
    onClose,
    onSave
}: {
    initial: RouterNetwork;
    /** The router's physical ports, offered as dedicated ports. */
    ports: readonly string[];
    passwordKept: boolean;
    onClose: () => void;
    onSave: (network: RouterNetwork, wifiPassword: string | null) => void;
}) {
    const t = useTranslations("router");
    const [name, setName] = useState(initial.name);
    const [vlan, setVlan] = useState(String(initial.vlan));
    const [cidr, setCidr] = useState(initial.cidr);
    const [gateway, setGateway] = useState(initial.gateway);
    const [role, setRole] = useState<NetworkRole>(initial.role);
    const [internet, setInternet] = useState(initial.internet);
    const [dhcp, setDhcp] = useState(initial.dhcp);
    const [accessPorts, setAccessPorts] = useState<string[]>([...initial.accessPorts]);
    const [wifiOn, setWifiOn] = useState(initial.wifi !== null);
    const [ssid, setSsid] = useState(initial.wifi?.ssid ?? initial.name);
    const [security, setSecurity] = useState<WifiSecurity>(initial.wifi?.security ?? "wpa2wpa3");
    const [password, setPassword] = useState("");

    const candidate = {
        ...initial,
        name,
        vlan: Number(vlan.replace(/\D/g, "")) || 0,
        cidr,
        gateway: gateway.trim() || firstHost(cidr),
        role,
        internet,
        dhcp,
        accessPorts,
        wifi: wifiOn ? { ssid, security } : null
    };
    const parsed = networkSchema.safeParse(candidate);
    const issueOf = (field: string, typed: string) => {
        if (typed.trim() === "" || parsed.success) return null;
        const issue = parsed.error.issues.find((one) => one.path.join(".") === field);
        if (!issue) return null;
        return t(
            `equipment.problems.${PROBLEMS.find((one) => one === issue.message) ?? "badText"}`
        );
    };
    const passwordNeeded = wifiOn && !passwordKept;
    const passwordBad = password !== "" && !WIFI_PASSWORD.test(password);
    const valid = parsed.success && !passwordBad && (!passwordNeeded || password !== "");

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent className="max-h-[90vh] overflow-y-auto overscroll-contain">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("equipment.networkTitle")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("equipment.networkBody")}</ui.DialogDescription>
                </ui.DialogHeader>
                <form
                    className="contents"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (valid && parsed.success) onSave(parsed.data, password || null);
                    }}
                >
                    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                        <Field id="net-name" label={`${t("name")} *`} error={issueOf("name", name)}>
                            <ui.Input
                                id="net-name"
                                value={name}
                                maxLength={32}
                                onChange={(event) => setName(event.target.value)}
                            />
                        </Field>
                        <Field
                            id="net-vlan"
                            label={`${t("vlanTag")} *`}
                            error={issueOf("vlan", vlan)}
                            hint={t("equipment.vlanHint")}
                        >
                            <ui.Input
                                id="net-vlan"
                                className="font-mono"
                                inputMode="numeric"
                                value={vlan}
                                onChange={(event) => setVlan(event.target.value)}
                            />
                        </Field>
                        <Field
                            id="net-cidr"
                            label={`${t("subnet")} *`}
                            error={issueOf("cidr", cidr)}
                            hint={t("subnetHint")}
                        >
                            <ui.Input
                                id="net-cidr"
                                className="font-mono"
                                value={cidr}
                                onChange={(event) => setCidr(event.target.value)}
                            />
                        </Field>
                        <Field
                            id="net-gateway"
                            label={t("routerAddress")}
                            error={issueOf("gateway", gateway)}
                            hint={t("routerAddressHint")}
                        >
                            <ui.Input
                                id="net-gateway"
                                className="font-mono"
                                placeholder={firstHost(cidr)}
                                value={gateway}
                                onChange={(event) => setGateway(event.target.value)}
                            />
                        </Field>
                        <Field
                            id="net-role"
                            label={t("equipment.role")}
                            hint={t(`equipment.roleHints.${role}`)}
                        >
                            <ui.Select
                                id="net-role"
                                aria-label={t("equipment.role")}
                                value={role}
                                onValueChange={(value) =>
                                    setRole(
                                        value === "guest"
                                            ? "guest"
                                            : value === "iot"
                                              ? "iot"
                                              : "trusted"
                                    )
                                }
                                options={[
                                    { value: "trusted", label: t("equipment.roles.trusted") },
                                    { value: "guest", label: t("equipment.roles.guest") },
                                    { value: "iot", label: t("equipment.roles.iot") }
                                ]}
                            />
                        </Field>
                        <div className="flex min-w-0 flex-col gap-2 pt-6">
                            <label className="flex min-w-0 items-center gap-2 text-sm">
                                <ui.Checkbox
                                    checked={internet}
                                    onChange={(event) => setInternet(event.target.checked)}
                                />
                                {t("internet")}
                            </label>
                            <label className="flex min-w-0 items-center gap-2 text-sm">
                                <ui.Checkbox
                                    checked={dhcp}
                                    onChange={(event) => setDhcp(event.target.checked)}
                                />
                                {t("equipment.dhcp")}
                            </label>
                        </div>
                        {ports.length > 0 ? (
                            <fieldset className="flex min-w-0 flex-col gap-1 sm:col-span-2">
                                <legend className="text-sm font-medium">
                                    {t("equipment.accessPorts")}
                                </legend>
                                <p className="text-xs text-muted-foreground">
                                    {t("equipment.accessPortsHint")}
                                </p>
                                <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1">
                                    {ports.map((port) => (
                                        <label
                                            key={port}
                                            className="flex items-center gap-1.5 font-mono text-xs"
                                        >
                                            <ui.Checkbox
                                                checked={accessPorts.includes(port)}
                                                onChange={(event) =>
                                                    setAccessPorts((now) =>
                                                        event.target.checked
                                                            ? [...now, port]
                                                            : now.filter((one) => one !== port)
                                                    )
                                                }
                                            />
                                            {port}
                                        </label>
                                    ))}
                                </div>
                            </fieldset>
                        ) : null}
                        <label className="flex min-w-0 items-center gap-2 text-sm font-medium sm:col-span-2">
                            <ui.Checkbox
                                checked={wifiOn}
                                onChange={(event) => setWifiOn(event.target.checked)}
                            />
                            {t("equipment.wifiOn")}
                        </label>
                        {wifiOn ? (
                            <>
                                <Field
                                    id="net-ssid"
                                    label={`${t("wifiName")} *`}
                                    error={issueOf("wifi.ssid", ssid)}
                                >
                                    <ui.Input
                                        id="net-ssid"
                                        value={ssid}
                                        onChange={(event) => setSsid(event.target.value)}
                                    />
                                </Field>
                                <Field
                                    id="net-security"
                                    label={t("equipment.security")}
                                    hint={t(`equipment.securityHints.${security}`)}
                                >
                                    <ui.Select
                                        id="net-security"
                                        aria-label={t("equipment.security")}
                                        value={security}
                                        onValueChange={(value) =>
                                            setSecurity(
                                                value === "wpa2"
                                                    ? "wpa2"
                                                    : value === "wpa3"
                                                      ? "wpa3"
                                                      : "wpa2wpa3"
                                            )
                                        }
                                        options={[
                                            {
                                                value: "wpa2wpa3",
                                                label: t("equipment.securityNames.wpa2wpa3")
                                            },
                                            {
                                                value: "wpa3",
                                                label: t("equipment.securityNames.wpa3")
                                            },
                                            {
                                                value: "wpa2",
                                                label: t("equipment.securityNames.wpa2")
                                            }
                                        ]}
                                    />
                                </Field>
                                {/* A Wi-Fi passphrase for devices to join, checked against WPA's own rule.
                                    enigma:allow-no-breach-check enigma:allow-identity-password */}
                                <Field
                                    id="net-password"
                                    label={`${t("wifiPassword")}${passwordNeeded ? " *" : ""}`}
                                    error={
                                        passwordBad ? t("equipment.problems.badWifiPassword") : null
                                    }
                                    hint={
                                        passwordKept
                                            ? t("keepPassword")
                                            : t("equipment.wifiPasswordHint")
                                    }
                                >
                                    <ui.Input
                                        id="net-password"
                                        type="password"
                                        autoComplete="new-password"
                                        value={password}
                                        onChange={(event) => setPassword(event.target.value)}
                                    />
                                </Field>
                            </>
                        ) : null}
                    </div>
                    <ui.DialogFooter>
                        <ui.Button type="button" variant="ghost" size="sm" onClick={onClose}>
                            {t("cancel")}
                        </ui.Button>
                        <ui.Button type="submit" size="sm" aria-disabled={!valid}>
                            {t("save")}
                        </ui.Button>
                    </ui.DialogFooter>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
