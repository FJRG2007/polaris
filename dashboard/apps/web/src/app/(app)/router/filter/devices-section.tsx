"use client";

/**
 * The Network filter's Devices: names for the addresses in the log, and groups of
 * devices with lists of their own. Each list adds through its header button and
 * a dialog, the way every list screen does.
 */

import { Pencil, Plus, Trash2 } from "lucide-react";
import { findListed } from "@/lib/list-entry";
import { useState, type FormEvent } from "react";
import {
    AlreadyListed,
    LISTED_ROW_FOCUS,
    listedRowId,
    useRevealListed
} from "@/components/already-listed";
import {
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input
} from "@polaris/ui";
import * as dns from "@/lib/dns-blocker/settings";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { GroupDialog } from "./group-dialog";
import { NetworkRulesCard } from "./network-rules-card";
import { useListLabel } from "./dns-insights";
import { useDnsBlocker, useField } from "./dns-blocker-context";
import { DnsNetworkCard } from "./network-card";
import { DnsSaveBar } from "./save-bar";

export function DnsDevicesSection() {
    const t = useTranslations("dnsBlocker");
    const [devices, setDevices] = useField("devices");
    const [clientGroups, setClientGroups] = useField("clientGroups");
    const { status, form } = useDnsBlocker();
    const listLabel = useListLabel();
    /** The address the device dialog opens with, or null while it is closed. */
    const [naming, setNaming] = useState<string | null>(null);
    /** The group dialog: the index being changed, "new", or closed. */
    const [grouping, setGrouping] = useState<number | "new" | null>(null);
    const devicesFull = devices.length >= dns.DNS_LIMITS.devices;
    const groupsFull = clientGroups.length >= dns.DNS_LIMITS.clientGroups;

    return (
        <div className="flex flex-col gap-4">
            {status?.state === "blocking" ? (
                <DnsNetworkCard onName={(address) => setNaming(address)} />
            ) : null}
            <NetworkRulesCard />
            <Card>
                <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                        <CardTitle>{t("devices.title")}</CardTitle>
                        <p className="text-xs text-muted-foreground">{t("devices.intro")}</p>
                    </div>
                    <Button
                        size="sm"
                        disabled={devicesFull}
                        title={devicesFull ? t("devices.full") : undefined}
                        onClick={() => setNaming("")}
                    >
                        <Plus className="size-4" />
                        {t("devices.addDevice")}
                    </Button>
                </CardHeader>
                <CardBody className="flex flex-col gap-3">
                    {devices.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t("devices.empty")}</p>
                    ) : (
                        <div className="overflow-x-auto rounded-lg border border-border">
                            <table className="w-full text-sm">
                                <thead className="bg-surface/60 text-start text-xs text-muted-foreground">
                                    <tr>
                                        <th
                                            scope="col"
                                            className="w-1/2 px-3 py-2 text-start font-medium"
                                        >
                                            {t("devices.name")}
                                        </th>
                                        <th
                                            scope="col"
                                            className="w-1/2 px-3 py-2 text-start font-medium"
                                        >
                                            {t("devices.address")}
                                        </th>
                                        <th scope="col" className="px-3 py-2">
                                            <span className="sr-only">{t("devices.actions")}</span>
                                        </th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {devices.map((device, index) => (
                                        <tr
                                            key={`${device.name}-${device.address}-${index}`}
                                            id={listedRowId("dns-device", device.address)}
                                            tabIndex={-1}
                                            className={`border-t border-border ${LISTED_ROW_FOCUS}`}
                                        >
                                            <td className="max-w-0 px-3 py-2 align-middle">
                                                <span
                                                    className="block truncate font-medium"
                                                    title={device.name}
                                                >
                                                    {device.name}
                                                </span>
                                            </td>
                                            <td className="max-w-0 px-3 py-2 align-middle">
                                                <span
                                                    className="block truncate text-xs text-muted-foreground"
                                                    title={device.address}
                                                >
                                                    {device.address}
                                                </span>
                                            </td>
                                            <td className="px-3 py-2 align-middle">
                                                <span className="flex justify-end">
                                                    <Button
                                                        size="icon"
                                                        variant="ghost"
                                                        aria-label={`${t("devices.remove")}: ${device.name}`}
                                                        title={t("devices.remove")}
                                                        onClick={() =>
                                                            setDevices((current) =>
                                                                current.filter(
                                                                    (_, at) => at !== index
                                                                )
                                                            )
                                                        }
                                                    >
                                                        <Trash2 className="size-4" />
                                                    </Button>
                                                </span>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </CardBody>
            </Card>

            <Card>
                <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                        <CardTitle>{t("groups.title")}</CardTitle>
                        <p className="text-xs text-muted-foreground">{t("groups.intro")}</p>
                    </div>
                    <Button
                        size="sm"
                        disabled={groupsFull}
                        title={groupsFull ? t("devices.full") : undefined}
                        onClick={() => setGrouping("new")}
                    >
                        <Plus className="size-4" />
                        {t("groups.add")}
                    </Button>
                </CardHeader>
                <CardBody className="flex flex-col gap-3">
                    {clientGroups.every((group) => group.networks?.length) ? (
                        <p className="text-sm text-muted-foreground">{t("groups.empty")}</p>
                    ) : null}
                    {clientGroups.map((group, index) =>
                        group.networks?.length ? null : (
                        <div
                            key={`${group.name}-${index}`}
                            className="flex min-w-0 items-start gap-2 rounded-md bg-muted p-2 text-sm"
                        >
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <span className="truncate font-medium" title={group.name}>
                                    {group.name}
                                </span>
                                <span
                                    className="truncate text-xs text-muted-foreground"
                                    title={group.clients.join(", ")}
                                >
                                    {group.clients.join(", ")}
                                </span>
                                <span className="truncate text-xs">
                                    {[
                                        ...group.categories,
                                        ...group.services.map(dns.dnsServiceList),
                                        ...group.serviceCategories.map(dns.dnsServiceCategoryList)
                                    ]
                                        .map(listLabel)
                                        .join(", ") || t("groups.nothing")}
                                </span>
                                {group.schedules.length > 0 ? (
                                    <span className="text-xs text-muted-foreground">
                                        {t("groups.ownHours", { count: group.schedules.length })}
                                    </span>
                                ) : null}
                            </div>
                            <Button
                                size="sm"
                                variant="ghost"
                                aria-label={t("groups.edit", { name: group.name })}
                                title={t("groups.edit", { name: group.name })}
                                onClick={() => setGrouping(index)}
                            >
                                <Pencil />
                            </Button>
                            <Button
                                size="sm"
                                variant="ghost"
                                aria-label={t("groups.remove")}
                                title={t("groups.remove")}
                                onClick={() =>
                                    setClientGroups((current) =>
                                        current.filter((_, at) => at !== index)
                                    )
                                }
                            >
                                <Trash2 />
                            </Button>
                        </div>
                        )
                    )}
                </CardBody>
            </Card>
            <DeviceDialog
                devices={devices}
                address={naming}
                onClose={() => setNaming(null)}
                onAdd={(device) => setDevices((current) => [...current, device])}
            />
            <GroupDialog
                open={grouping !== null}
                group={typeof grouping === "number" ? (clientGroups[grouping] ?? null) : null}
                sources={form.sources}
                customLists={form.customLists}
                onClose={() => setGrouping(null)}
                onSave={(group) =>
                    setClientGroups((current) =>
                        typeof grouping === "number"
                            ? current.map((item, at) => (at === grouping ? group : item))
                            : [...current, group]
                    )
                }
            />
            <DnsSaveBar />
        </div>
    );
}

/** Names one device; `address` is what it opens with (from the network card), null while closed. */
function DeviceDialog({
    devices,
    address,
    onClose,
    onAdd
}: {
    /** The devices already named: the same address again is refused as it is typed. */
    devices: readonly dns.DnsDevice[];
    address: string | null;
    onClose: () => void;
    onAdd: (device: dns.DnsDevice) => void;
}) {
    const t = useTranslations("dnsBlocker");
    const [deviceName, setDeviceName] = useState("");
    const [deviceAddress, setDeviceAddress] = useState("");
    const [openedWith, setOpenedWith] = useState<string | null>(null);
    if (address !== openedWith) {
        setOpenedWith(address);
        if (address !== null) {
            setDeviceName("");
            setDeviceAddress(address);
        }
    }
    const newDevice = dns.dnsDeviceSchema.safeParse({ name: deviceName, address: deviceAddress });
    const { reveal, onCloseAutoFocus } = useRevealListed();
    // Saving refuses a repeated address too (`addsRepeatedDevice`); this says so as it is typed.
    const listed = findListed(devices, deviceAddress, (device) => device.address);
    const deviceIssue = newDevice.success
        ? null
        : (newDevice.error.issues.find((issue) =>
              issue.path[0] === "name" ? deviceName.trim() !== "" : deviceAddress.trim() !== ""
          )?.message ?? null);

    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (!newDevice.success || listed) return;
        onAdd(newDevice.data);
        onClose();
    };

    return (
        <Dialog open={address !== null} onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-md" onCloseAutoFocus={onCloseAutoFocus}>
                <DialogHeader>
                    <DialogTitle>{t("devices.addTitle")}</DialogTitle>
                    <DialogDescription>{t("devices.intro")}</DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-3" onSubmit={submit}>
                    <Input
                        autoFocus={address === ""}
                        value={deviceName}
                        placeholder={t("devices.namePlaceholder")}
                        aria-label={t("devices.name")}
                        aria-invalid={deviceIssue === "invalidDeviceName"}
                        onChange={(event) => setDeviceName(event.target.value)}
                    />
                    <Input
                        value={deviceAddress}
                        placeholder="192.168.1.20"
                        aria-label={t("devices.address")}
                        aria-invalid={deviceIssue === "invalidDeviceAddress" || listed !== null}
                        onChange={(event) => setDeviceAddress(event.target.value)}
                    />
                    {listed ? (
                        <AlreadyListed
                            name={listed.name}
                            onShow={() => {
                                reveal(listedRowId("dns-device", listed.address));
                                onClose();
                            }}
                        />
                    ) : deviceIssue ? (
                        <span className="text-xs text-danger-ink">
                            {deviceIssue === "invalidDeviceName"
                                ? t("validation.invalidDeviceName")
                                : t("validation.invalidDeviceAddress")}
                        </span>
                    ) : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {t("devices.cancel")}
                        </Button>
                        <Button type="submit" disabled={!newDevice.success || listed !== null}>
                            {t("devices.add")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
