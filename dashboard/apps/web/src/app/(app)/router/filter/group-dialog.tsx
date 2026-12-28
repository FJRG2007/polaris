"use client";

/**
 * A device group, new or being changed: its devices, what it blocks, and hours
 * of its own.
 */

import type { FilterNetwork } from "@/lib/dns-blocker/not-reached";
import { useState, type FormEvent } from "react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    Switch,
    useResetOnOpen
} from "@polaris/ui";
import * as dns from "@/lib/dns-blocker/settings";
import { ServicesPicker } from "./services-picker";
import { ScheduleEditor } from "./schedule-editor";
import { RuleField, lines, rejected } from "./fields";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** Addresses, a range and a name pattern, as typed into a group. */
const GROUP_CLIENTS_EXAMPLE = "192.168.1.20\n192.168.1.64/26\nkids-*"; // i18n-ignore example values

export function GroupDialog({
    open,
    group,
    sources,
    customLists,
    networks,
    preset,
    onClose,
    onSave
}: {
    open: boolean;
    /** The group being changed, or null for a new one. */
    group: dns.DnsClientGroup | null;
    /** The network's lists, which say which categories can be given hours. */
    sources: string[];
    customLists: dns.DnsSettings["customLists"];
    /** Given for a network rule: the group is for whole networks, not devices. */
    networks?: readonly FilterNetwork[];
    /** What a new network rule starts with: what everybody blocks. */
    preset?: Pick<dns.DnsClientGroup, "categories" | "services" | "serviceCategories">;
    onClose: () => void;
    onSave: (group: dns.DnsClientGroup) => void;
}) {
    const t = useTranslations("dnsBlocker");
    const [name, setName] = useState("");
    const [clients, setClients] = useState("");
    const [categories, setCategories] = useState<dns.DnsCategory[]>([]);
    const [services, setServices] = useState<string[]>([]);
    const [serviceCategories, setServiceCategories] = useState<string[]>([]);
    const [schedules, setSchedules] = useState<dns.DnsSchedule[]>([]);
    const [picked, setPicked] = useState<string[]>([]);
    useResetOnOpen(open, () => {
        setPicked(group?.networks ?? []);
        setName(group?.name ?? "");
        setClients(group?.clients.join("\n") ?? "");
        setCategories(group?.categories ?? preset?.categories ?? []);
        setServices(group?.services ?? preset?.services ?? []);
        setServiceCategories(group?.serviceCategories ?? preset?.serviceCategories ?? []);
        setSchedules(group?.schedules ?? []);
    });
    const listed = new Set<string>(dns.dnsListedCategories({ sources, customLists }));
    // Only what this group blocks can be given hours of its own.
    const lists = [
        ...categories.filter((category) => listed.has(category)),
        ...services.map(dns.dnsServiceList),
        ...serviceCategories.map(dns.dnsServiceCategoryList)
    ];
    const parsed = dns.dnsClientGroupSchema.safeParse({
        name,
        clients: lines(clients),
        ...(networks ? { networks: picked } : {}),
        categories,
        services,
        serviceCategories,
        // Hours of a list no longer blocked here are dropped with it.
        schedules: schedules.flatMap((item) => {
            const kept = item.lists.filter(
                (list) => lists.includes(list) || categories.includes(list as dns.DnsCategory)
            );
            return kept.length > 0 ? [{ ...item, lists: kept }] : [];
        })
    });

    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (!parsed.success) return;
        onSave(parsed.data);
        onClose();
    };

    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>
                        {networks
                            ? t(group ? "networkRules.editTitle" : "networkRules.addTitle")
                            : t(group ? "groups.editTitle" : "groups.addTitle")}
                    </DialogTitle>
                    <DialogDescription>
                        {t(networks ? "networkRules.intro" : "groups.intro")}
                    </DialogDescription>
                </DialogHeader>
                <form className="flex min-w-0 flex-col gap-4" onSubmit={submit}>
                    <Input
                        autoFocus
                        value={name}
                        placeholder={t(
                            networks ? "networkRules.namePlaceholder" : "groups.namePlaceholder"
                        )}
                        aria-label={t("groups.name")}
                        onChange={(event) => setName(event.target.value)}
                    />
                    {networks ? (
                        <NetworkChoices
                            networks={networks}
                            picked={picked}
                            onPicked={setPicked}
                        />
                    ) : (
                        <RuleField
                            label={t("groups.clients")}
                            value={clients}
                            onChange={setClients}
                            bad={rejected(clients, dns.normalizeDnsClient)}
                            badText={t("validation.invalidClient")}
                            placeholder={GROUP_CLIENTS_EXAMPLE}
                        />
                    )}
                    <div className="flex flex-wrap gap-x-4 gap-y-2">
                        {dns.DNS_CATEGORIES.map((category) => (
                            <label key={category} className="flex items-center gap-2 text-sm">
                                <Switch
                                    checked={categories.includes(category)}
                                    onChange={(on: boolean) =>
                                        setCategories((current) =>
                                            on
                                                ? [...current, category]
                                                : current.filter((item) => item !== category)
                                        )
                                    }
                                />
                                <span>{t(`categories.${category}`)}</span>
                            </label>
                        ))}
                    </div>
                    <div className="flex min-w-0 flex-col gap-2">
                        <h4 className="text-sm font-medium">{t("services.title")}</h4>
                        <ServicesPicker
                            services={services}
                            categories={serviceCategories}
                            onServices={setServices}
                            onCategories={setServiceCategories}
                        />
                    </div>
                    <div className="flex min-w-0 flex-col gap-2">
                        <h4 className="text-sm font-medium">
                            {t(networks ? "networkRules.hours" : "groups.hours")}
                        </h4>
                        <ScheduleEditor
                            schedules={schedules}
                            lists={lists}
                            max={dns.DNS_LIMITS.groupSchedules}
                            empty={t("groups.noHours")}
                            onChange={setSchedules}
                        />
                    </div>
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {t("devices.cancel")}
                        </Button>
                        <Button type="submit" disabled={!parsed.success}>
                            {t(group ? "groups.save" : networks ? "networkRules.add" : "groups.add")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}

/** The networks a rule is for. One the filter cannot tell apart says why. */
function NetworkChoices({
    networks,
    picked,
    onPicked
}: {
    networks: readonly FilterNetwork[];
    picked: string[];
    onPicked: (next: string[]) => void;
}) {
    const t = useTranslations("dnsBlocker");
    return (
        <div className="flex min-w-0 flex-col gap-2">
            {networks.map((network) => (
                <label key={network.cidr} className="flex min-w-0 items-center gap-2 text-sm">
                    <Switch
                        checked={picked.includes(network.cidr)}
                        disabled={network.legged}
                        onChange={(on: boolean) =>
                            onPicked(
                                on
                                    ? [...picked, network.cidr]
                                    : picked.filter((item) => item !== network.cidr)
                            )
                        }
                    />
                    <span className="truncate">{network.name}</span>
                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                        {network.legged ? t("networkRules.legged") : network.cidr}
                    </span>
                </label>
            ))}
        </div>
    );
}
