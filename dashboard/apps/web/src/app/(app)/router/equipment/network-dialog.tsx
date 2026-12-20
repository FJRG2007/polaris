"use client";

/** One network of a MikroTik router, added or edited in the draft: VLAN, subnet, role, Wi-Fi. */

import { useEffect, useState } from "react";
import * as ui from "@polaris/ui";
import { KeyRound, Plus, Share2, Trash2 } from "lucide-react";
import * as actions from "./actions";
import type { ApGroup } from "@/lib/router/equipment/network-service";
import { Field } from "../router-field";
import { PortMultiSelect } from "../port-select";
import type { PortEntry } from "@/lib/router/ports";
import { AdvancedSection } from "./advanced-section";
import { ApGroupPicker } from "./ap-group-picker";
import { PortalFields } from "./portal-fields";
import { type PortalConfig } from "@/lib/router/portal/schema";
import { firstHost } from "@/lib/vpn/networks";
import { reachesByDefault } from "@/lib/router/equipment/legs";
import { usePasswordBreached } from "@/lib/use-password-safety";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    LEASE_MINUTES,
    leaseTime,
    MAX_PLAN_PORTS,
    MAX_RESERVATIONS,
    networkSchema,
    WIFI_BANDS,
    WIFI_PASSWORD,
    type NetworkRole,
    type WifiBand,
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
    "ssidTooLong",
    "poolOutside",
    "poolOrder",
    "poolGateway",
    "badLease",
    "badDomain",
    "badMac",
    "reservationOutside",
    "macTaken",
    "addressTaken",
    "sixNeedsWpa3",
    "badLegAddress",
    "legReserved",
    "portalNeedsLeg",
    "portalNeedsDhcp",
    "portalNotHere",
    "badSession",
    "badRetention"
] as const;

/** Lease lengths offered, in minutes: the router's own 30 minutes and what is usual. */
const LEASES = [10, 30, 60, 240, 720, 1440, 10080, 43200];

export function NetworkDialog({
    initial,
    ports,
    passwordKept,
    onClose,
    onSave,
    onShare
}: {
    initial: RouterNetwork;
    /** The router's ports that can be dedicated to this network, with what each already does. */
    ports: readonly PortEntry[];
    passwordKept: boolean;
    onClose: () => void;
    onSave: (network: RouterNetwork, wifiPassword: string | null) => void;
    /** Show or share the saved password; given only where Polaris keeps one. It closes this dialog. */
    onShare?: (mode: "password" | "share") => void;
}) {
    const t = useTranslations("router");
    const [name, setName] = useState(initial.name);
    const [vlan, setVlan] = useState(String(initial.vlan));
    const [cidr, setCidr] = useState(initial.cidr);
    const [gateway, setGateway] = useState(initial.gateway);
    const [role, setRole] = useState<NetworkRole>(initial.role);
    const [internet, setInternet] = useState(initial.internet);
    const [dhcp, setDhcp] = useState(initial.dhcp);
    const [reach, setReach] = useState(initial.polarisReach);
    // A new network follows its role's default until somebody ticks the box; a
    // saved one keeps what it has, so changing its role never moves Polaris.
    const [reachTouched, setReachTouched] = useState(initial.name !== "");
    const [portal, setPortal] = useState<PortalConfig | null>(initial.portal);
    const [legAddress, setLegAddress] = useState(initial.polarisAddress ?? "");
    const [accessPorts, setAccessPorts] = useState<string[]>([...initial.accessPorts]);
    const [wifiOn, setWifiOn] = useState(initial.wifi !== null);
    // Empty means "called like the network": the name shows as its placeholder.
    const [ssid, setSsid] = useState(
        initial.wifi && initial.wifi.ssid !== initial.name ? initial.wifi.ssid : ""
    );
    const wifiName = ssid.trim() || name.trim();
    const [security, setSecurity] = useState<WifiSecurity>(initial.wifi?.security ?? "wpa2wpa3");
    const [password, setPassword] = useState("");
    const [repeat, setRepeat] = useState("");
    const [poolFirst, setPoolFirst] = useState(initial.pool?.first ?? "");
    const [poolLast, setPoolLast] = useState(initial.pool?.last ?? "");
    const [leaseMinutes, setLeaseMinutes] = useState(initial.leaseMinutes);
    const [dnsServers, setDnsServers] = useState(initial.dnsServers.join(", "));
    const [domain, setDomain] = useState(initial.domain);
    const [ntpServer, setNtpServer] = useState(initial.ntpServer);
    const [reservations, setReservations] = useState<{ mac: string; address: string }[]>(
        initial.reservations.map((one) => ({ ...one }))
    );
    const [bands, setBands] = useState<WifiBand[]>([...(initial.wifi?.bands ?? [])]);
    const [apGroups, setApGroups] = useState<string[]>([...(initial.wifi?.apGroups ?? [])]);
    const [groupList, setGroupList] = useState<ApGroup[] | null>(null);
    const [hidden, setHidden] = useState(initial.wifi?.hidden ?? false);
    const [isolation, setIsolation] = useState(initial.wifi?.isolation ?? false);

    // The controller's groups of access points, read once Wi-Fi is on.
    useEffect(() => {
        if (!wifiOn || groupList !== null) return;
        let live = true;
        void actions.listApGroupsAction().then((answer) => {
            if (live) setGroupList("groups" in answer ? answer.groups : []);
        });
        return () => {
            live = false;
        };
    }, [wifiOn, groupList]);

    const candidate = {
        ...initial,
        name,
        vlan: Number(vlan.replace(/\D/g, "")) || 0,
        cidr,
        gateway: gateway.trim() || firstHost(cidr),
        role,
        internet,
        dhcp,
        // A portal's login page lives on Polaris's own address on the network.
        polarisReach: reach || portal !== null,
        polarisAddress: (reach || portal) && legAddress.trim() ? legAddress.trim() : null,
        portal,
        accessPorts,
        wifi: wifiOn ? { ssid: wifiName, security, bands, hidden, isolation, apGroups } : null,
        pool: poolFirst.trim() || poolLast.trim() ? { first: poolFirst, last: poolLast } : null,
        leaseMinutes,
        dnsServers: dnsServers.split(/[\s,;]+/).filter((one) => one !== ""),
        domain,
        ntpServer: ntpServer.trim(),
        reservations: dhcp ? reservations : []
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
    const issueAt = (field: string) => {
        if (parsed.success) return null;
        const issue = parsed.error.issues.find((one) => one.path.join(".") === field);
        return issue
            ? t(`equipment.problems.${PROBLEMS.find((one) => one === issue.message) ?? "badText"}`)
            : null;
    };
    const leases = LEASES.includes(leaseMinutes)
        ? LEASES
        : [...LEASES, leaseMinutes].sort((a, b) => a - b);
    // An open network has no password: nothing typed for another mode is sent or judged.
    const open = security === "open";
    const passwordNeeded = wifiOn && !open && !passwordKept;
    const passwordBad = !open && password !== "" && !WIFI_PASSWORD.test(password);
    // Typed blind, so a new one is asked twice; the second is only judged once it is as long.
    const repeatMissing = !open && password !== "" && repeat === "";
    const repeatWrong = !open && repeat !== "" && repeat.length >= password.length && repeat !== password;
    const passwordLeaked = usePasswordBreached(passwordBad || open ? "" : password, 8);
    const valid =
        parsed.success &&
        !passwordBad &&
        !passwordLeaked &&
        (!passwordNeeded || password !== "") &&
        (open || password === "" || repeat === password);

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
                        if (valid && parsed.success) onSave(parsed.data, open ? null : password || null);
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
                                onValueChange={(value) => {
                                    const next: NetworkRole =
                                        value === "guest"
                                            ? "guest"
                                            : value === "iot"
                                              ? "iot"
                                              : "trusted";
                                    setRole(next);
                                    if (!reachTouched) setReach(reachesByDefault(next));
                                }}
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
                            <label className="flex min-w-0 items-center gap-2 text-sm">
                                <ui.Checkbox
                                    checked={reach || portal !== null}
                                    disabled={portal !== null}
                                    onChange={(event) => {
                                        setReachTouched(true);
                                        setReach(event.target.checked);
                                    }}
                                />
                                {t("equipment.legReach")}
                            </label>
                            {reach || portal ? (
                                <p className="text-xs text-muted-foreground">
                                    {t("equipment.legReachHint")}
                                </p>
                            ) : null}
                        </div>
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
                                    label={t("wifiName")}
                                    error={issueOf("wifi.ssid", wifiName)}
                                >
                                    <ui.Input
                                        id="net-ssid"
                                        value={ssid}
                                        placeholder={name.trim()}
                                        onChange={(event) => setSsid(event.target.value)}
                                    />
                                </Field>
                                <Field
                                    id="net-security"
                                    label={t("equipment.security")}
                                    hint={t(
                                        `equipment.securityHints.${security === "open" && portal ? "openPortal" : security}`
                                    )}
                                >
                                    <ui.Select
                                        id="net-security"
                                        aria-label={t("equipment.security")}
                                        value={security}
                                        onValueChange={(value) =>
                                            setSecurity(
                                                value === "wpa2" ||
                                                    value === "wpa3" ||
                                                    value === "open"
                                                    ? value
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
                                            },
                                            {
                                                value: "open",
                                                label: t("equipment.securityNames.open")
                                            }
                                        ]}
                                    />
                                </Field>
                                {/* A Wi-Fi passphrase for devices to join: WPA's own rule, and the
                                    breach corpus as it is typed (the server asks again on Apply).
                                    enigma:allow-identity-password */}
                                {open ? null : (
                                <Field
                                    id="net-password"
                                    label={`${t("wifiPassword")}${passwordNeeded ? " *" : ""}`}
                                    error={
                                        passwordBad
                                            ? t("equipment.problems.badWifiPassword")
                                            : passwordLeaked
                                              ? t("equipment.problems.wifiBreached")
                                              : null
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
                                        generate="wifi"
                                        onGenerate={(made) => {
                                            setPassword(made);
                                            setRepeat(made);
                                        }}
                                        autoComplete="new-password"
                                        value={password}
                                        onChange={(event) => setPassword(event.target.value)}
                                    />
                                </Field>
                                )}
                                {!open && onShare ? (
                                    <div className="flex min-w-0 flex-wrap gap-2">
                                        <ui.Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            onClick={() => onShare("password")}
                                        >
                                            <KeyRound className="size-4" aria-hidden />
                                            {t("wifiShare.show")}
                                        </ui.Button>
                                        <ui.Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            onClick={() => onShare("share")}
                                        >
                                            <Share2 className="size-4" aria-hidden />
                                            {t("wifiShare.share")}
                                        </ui.Button>
                                    </div>
                                ) : null}
                                {!open && password !== "" ? (
                                    <Field
                                        id="net-password-repeat"
                                        label={`${t("wifiPasswordRepeat")}${repeatMissing ? " *" : ""}`}
                                        error={
                                            repeatWrong
                                                ? t("equipment.problems.wifiPasswordMismatch")
                                                : null
                                        }
                                    >
                                        <ui.Input
                                            id="net-password-repeat"
                                            type="password"
                                            autoComplete="new-password"
                                            value={repeat}
                                            onChange={(event) => setRepeat(event.target.value)}
                                        />
                                    </Field>
                                ) : null}
                            </>
                        ) : null}
                        <PortalFields
                            value={portal}
                            onChange={(next) => {
                                setPortal(next);
                                if (next && !dhcp) setDhcp(true);
                            }}
                            error={issueAt}
                        />
                        {dhcp || wifiOn || reach || portal || ports.length > 0 ? (
                            <AdvancedSection
                                className="sm:col-span-2"
                                open={initial.accessPorts.length > 0}
                            >
                                {ports.length > 0 ? (
                                    <Field
                                        id="net-access-ports"
                                        label={t("equipment.accessPorts")}
                                        hint={
                                            accessPorts.length >= MAX_PLAN_PORTS
                                                ? t("equipment.portsFull", {
                                                      count: MAX_PLAN_PORTS
                                                  })
                                                : t("equipment.accessPortsHint")
                                        }
                                    >
                                        <PortMultiSelect
                                            id="net-access-ports"
                                            aria-label={t("equipment.accessPorts")}
                                            values={accessPorts}
                                            onValuesChange={setAccessPorts}
                                            ports={ports}
                                            max={MAX_PLAN_PORTS}
                                            placeholder={t("equipment.accessPortsPick")}
                                        />
                                    </Field>
                                ) : null}
                                {reach || portal ? (
                                    <Field
                                        id="net-leg-address"
                                        label={t("equipment.legAddress")}
                                        error={issueAt("polarisAddress")}
                                        hint={t("equipment.legAddressHint")}
                                    >
                                        <ui.Input
                                            id="net-leg-address"
                                            className="font-mono"
                                            placeholder={t("equipment.legAddressAuto")}
                                            value={legAddress}
                                            onChange={(event) => setLegAddress(event.target.value)}
                                        />
                                    </Field>
                                ) : null}
                                {dhcp ? (
                                    <>
                                        <Field
                                            id="net-pool-first"
                                            label={t("equipment.poolFirst")}
                                            error={issueAt("pool.first") ?? issueAt("pool")}
                                            hint={t("equipment.poolHint")}
                                        >
                                            <ui.Input
                                                id="net-pool-first"
                                                className="font-mono"
                                                placeholder={t("equipment.poolAuto")}
                                                value={poolFirst}
                                                onChange={(event) =>
                                                    setPoolFirst(event.target.value)
                                                }
                                            />
                                        </Field>
                                        <Field
                                            id="net-pool-last"
                                            label={t("equipment.poolLast")}
                                            error={issueAt("pool.last")}
                                        >
                                            <ui.Input
                                                id="net-pool-last"
                                                className="font-mono"
                                                placeholder={t("equipment.poolAuto")}
                                                value={poolLast}
                                                onChange={(event) =>
                                                    setPoolLast(event.target.value)
                                                }
                                            />
                                        </Field>
                                        <Field
                                            id="net-lease"
                                            label={t("equipment.leaseTime")}
                                            hint={t("equipment.leaseHint")}
                                        >
                                            <ui.Select
                                                id="net-lease"
                                                aria-label={t("equipment.leaseTime")}
                                                value={String(leaseMinutes)}
                                                onValueChange={(value) =>
                                                    setLeaseMinutes(
                                                        Number(value) || LEASE_MINUTES.default
                                                    )
                                                }
                                                options={leases.map((minutes) => ({
                                                    value: String(minutes),
                                                    label: leaseTime(minutes)
                                                }))}
                                            />
                                        </Field>
                                        <Field
                                            id="net-dns"
                                            label={t("equipment.dnsServers")}
                                            error={issueAt("dnsServers") ?? issueAt("dnsServers.0")}
                                            hint={t("equipment.dnsHint")}
                                        >
                                            <ui.Input
                                                id="net-dns"
                                                className="font-mono"
                                                placeholder={gateway.trim() || firstHost(cidr)}
                                                value={dnsServers}
                                                onChange={(event) =>
                                                    setDnsServers(event.target.value)
                                                }
                                            />
                                        </Field>
                                        <Field
                                            id="net-domain"
                                            label={t("equipment.domain")}
                                            error={issueAt("domain")}
                                        >
                                            <ui.Input
                                                id="net-domain"
                                                className="font-mono"
                                                value={domain}
                                                onChange={(event) => setDomain(event.target.value)}
                                            />
                                        </Field>
                                        <Field
                                            id="net-ntp"
                                            label={t("equipment.ntpServer")}
                                            error={issueAt("ntpServer")}
                                        >
                                            <ui.Input
                                                id="net-ntp"
                                                className="font-mono"
                                                value={ntpServer}
                                                onChange={(event) =>
                                                    setNtpServer(event.target.value)
                                                }
                                            />
                                        </Field>
                                        <fieldset className="flex min-w-0 flex-col gap-2 sm:col-span-2">
                                            <legend className="text-sm font-medium">
                                                {t("equipment.reservations")}
                                            </legend>
                                            <p className="text-xs text-muted-foreground">
                                                {t("equipment.reservationsHint")}
                                            </p>
                                            {reservations.map((one, index) => (
                                                <div
                                                    key={index}
                                                    className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-2"
                                                >
                                                    <div className="flex min-w-0 flex-col gap-1">
                                                        <ui.Input
                                                            aria-label={t(
                                                                "equipment.reservationMac"
                                                            )}
                                                            placeholder={t(
                                                                "equipment.reservationMac"
                                                            )}
                                                            className="font-mono"
                                                            value={one.mac}
                                                            onChange={(event) =>
                                                                setReservations((now) =>
                                                                    now.map((row, at) =>
                                                                        at === index
                                                                            ? {
                                                                                  ...row,
                                                                                  mac: event.target
                                                                                      .value
                                                                              }
                                                                            : row
                                                                    )
                                                                )
                                                            }
                                                        />
                                                        {issueAt(`reservations.${index}.mac`) ? (
                                                            <p
                                                                role="alert"
                                                                className="text-xs text-danger"
                                                            >
                                                                {issueAt(
                                                                    `reservations.${index}.mac`
                                                                )}
                                                            </p>
                                                        ) : null}
                                                    </div>
                                                    <div className="flex min-w-0 flex-col gap-1">
                                                        <ui.Input
                                                            aria-label={t(
                                                                "equipment.reservationAddress"
                                                            )}
                                                            placeholder={t(
                                                                "equipment.reservationAddress"
                                                            )}
                                                            className="font-mono"
                                                            value={one.address}
                                                            onChange={(event) =>
                                                                setReservations((now) =>
                                                                    now.map((row, at) =>
                                                                        at === index
                                                                            ? {
                                                                                  ...row,
                                                                                  address:
                                                                                      event.target
                                                                                          .value
                                                                              }
                                                                            : row
                                                                    )
                                                                )
                                                            }
                                                        />
                                                        {issueAt(
                                                            `reservations.${index}.address`
                                                        ) ? (
                                                            <p
                                                                role="alert"
                                                                className="text-xs text-danger"
                                                            >
                                                                {issueAt(
                                                                    `reservations.${index}.address`
                                                                )}
                                                            </p>
                                                        ) : null}
                                                    </div>
                                                    <ui.Button
                                                        type="button"
                                                        variant="ghost"
                                                        size="icon-sm"
                                                        aria-label={t("remove")}
                                                        title={t("remove")}
                                                        onClick={() =>
                                                            setReservations((now) =>
                                                                now.filter((_, at) => at !== index)
                                                            )
                                                        }
                                                    >
                                                        <Trash2 className="size-4" aria-hidden />
                                                    </ui.Button>
                                                </div>
                                            ))}
                                            {reservations.length < MAX_RESERVATIONS ? (
                                                <ui.Button
                                                    type="button"
                                                    variant="outline"
                                                    size="sm"
                                                    className="self-start"
                                                    onClick={() =>
                                                        setReservations((now) => [
                                                            ...now,
                                                            { mac: "", address: "" }
                                                        ])
                                                    }
                                                >
                                                    <Plus className="size-4" aria-hidden />
                                                    {t("equipment.addReservation")}
                                                </ui.Button>
                                            ) : null}
                                        </fieldset>
                                    </>
                                ) : null}
                                {wifiOn ? (
                                    <>
                                        <fieldset className="flex min-w-0 flex-col gap-1 sm:col-span-2">
                                            <legend className="text-sm font-medium">
                                                {t("equipment.bands")}
                                            </legend>
                                            <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1">
                                                {WIFI_BANDS.map((band) => (
                                                    <label
                                                        key={band}
                                                        className="flex items-center gap-1.5 text-sm"
                                                    >
                                                        <ui.Checkbox
                                                            checked={bands.includes(band)}
                                                            onChange={(event) =>
                                                                setBands((now) =>
                                                                    event.target.checked
                                                                        ? [...now, band]
                                                                        : now.filter(
                                                                              (one) => one !== band
                                                                          )
                                                                )
                                                            }
                                                        />
                                                        {t(`equipment.bandNames.${band}`)}
                                                    </label>
                                                ))}
                                            </div>
                                            {issueAt("wifi.bands") ? (
                                                <p role="alert" className="text-xs text-danger">
                                                    {issueAt("wifi.bands")}
                                                </p>
                                            ) : (
                                                <p className="text-xs text-muted-foreground">
                                                    {t("equipment.bandsHint")}
                                                </p>
                                            )}
                                        </fieldset>
                                        <ApGroupPicker
                                            groups={groupList}
                                            selected={apGroups}
                                            onChange={setApGroups}
                                        />
                                        <label className="flex min-w-0 items-center gap-2 text-sm">
                                            <ui.Checkbox
                                                checked={hidden}
                                                onChange={(event) =>
                                                    setHidden(event.target.checked)
                                                }
                                            />
                                            {t("equipment.hiddenSsid")}
                                        </label>
                                        <label className="flex min-w-0 items-center gap-2 text-sm">
                                            <ui.Checkbox
                                                checked={isolation}
                                                onChange={(event) =>
                                                    setIsolation(event.target.checked)
                                                }
                                            />
                                            {t("equipment.clientIsolation")}
                                        </label>
                                    </>
                                ) : null}
                            </AdvancedSection>
                        ) : null}
                    </div>
                    <ui.DialogFooter>
                        <ui.Button type="button" variant="ghost" size="sm" onClick={onClose}>
                            {t("cancel")}
                        </ui.Button>
                        <ui.Button type="submit" size="sm" aria-disabled={!valid}>
                            {t("apply")}
                        </ui.Button>
                    </ui.DialogFooter>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
