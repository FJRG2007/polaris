"use client";

/**
 * What a whole network (a VLAN, a guest Wi-Fi) blocks and when, instead of the
 * lists everybody gets. Kept with the device groups, as a group for networks.
 */

import { useEffect, useState } from "react";
import { GroupDialog } from "./group-dialog";
import { dnsNetworksAction } from "./actions";
import { useListLabel } from "./dns-insights";
import * as dns from "@/lib/dns-blocker/settings";
import { useForceFilter } from "./use-force-filter";
import { Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { useDnsBlocker, useField } from "./dns-blocker-context";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { FilterNetwork } from "@/lib/dns-blocker/not-reached";
import { Button, Card, CardBody, CardHeader, CardTitle, Skeleton } from "@polaris/ui";

export function NetworkRulesCard() {
    const t = useTranslations("dnsBlocker");
    const [clientGroups, setClientGroups] = useField("clientGroups");
    const { form } = useDnsBlocker();
    const listLabel = useListLabel();
    const [networks, setNetworks] = useState<FilterNetwork[] | null>(null);
    const [read, setRead] = useState(0);
    const [editing, setEditing] = useState<number | "new" | null>(null);
    const { force, forcing, error, confirmElement } = useForceFilter(() =>
        setRead((current) => current + 1)
    );

    useEffect(() => {
        let gone = false;
        void dnsNetworksAction()
            .then((result) => {
                if (!gone) setNetworks(result.error === undefined ? result.networks : []);
            })
            .catch(() => !gone && setNetworks([]));
        return () => {
            gone = true;
        };
    }, [read]);

    const rules = clientGroups.flatMap((group, index) =>
        group.networks?.length ? [{ group, index }] : []
    );
    // Without a router Polaris manages there are no networks to choose.
    if (networks?.length === 0 && rules.length === 0) return null;

    const nameOf = (cidr: string) => networks?.find((one) => one.cidr === cidr)?.name ?? cidr;
    const full = clientGroups.length >= dns.DNS_LIMITS.clientGroups;

    // A rule only matches a network whose lookups reach the filter.
    const unsent = (networks ?? []).filter(
        (one) =>
            one.supported &&
            !one.legged &&
            !one.filtered &&
            rules.some((rule) => rule.group.networks!.includes(one.cidr))
    );
    const send = () =>
        force(
            [...new Set(unsent.map((one) => one.routerId))].map((routerId) => ({
                routerId,
                // Those already sent stay: the router's rules are replaced whole.
                networkIds: (networks ?? [])
                    .filter(
                        (one) => one.routerId === routerId && (one.filtered || unsent.includes(one))
                    )
                    .map((one) => one.id)
            }))
        );

    return (
        <Card>
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                    <CardTitle>{t("networkRules.title")}</CardTitle>
                    <p className="text-xs text-muted-foreground">{t("networkRules.intro")}</p>
                </div>
                <Button
                    size="sm"
                    disabled={!networks || full}
                    title={full ? t("devices.full") : undefined}
                    onClick={() => setEditing("new")}
                >
                    <Plus className="size-4" />
                    {t("networkRules.add")}
                </Button>
            </CardHeader>
            <CardBody className="flex flex-col gap-3">
                {!networks ? (
                    <Skeleton className="h-5 w-2/3" />
                ) : rules.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("networkRules.empty")}</p>
                ) : null}
                {rules.map(({ group, index }) => (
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
                                title={group.networks!.join(", ")}
                            >
                                {group.networks!.map(nameOf).join(", ")}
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
                            onClick={() => setEditing(index)}
                        >
                            <Pencil />
                        </Button>
                        <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t("networkRules.remove")}
                            title={t("networkRules.remove")}
                            onClick={() =>
                                setClientGroups((current) =>
                                    current.filter((_, at) => at !== index)
                                )
                            }
                        >
                            <Trash2 />
                        </Button>
                    </div>
                ))}
                {unsent.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-md bg-warning-soft p-2">
                        <p className="min-w-0 flex-[1_1_16rem] text-sm text-warning-ink">
                            {t("networkRules.unsent", {
                                names: unsent.map((one) => one.name).join(", ")
                            })}
                        </p>
                        <Button
                            size="sm"
                            variant="secondary"
                            className="ms-auto shrink-0"
                            disabled={forcing}
                            onClick={() => void send()}
                        >
                            {forcing ? <Loader2 className="size-4 animate-spin" /> : null}
                            {t("routerOnly.fix")}
                        </Button>
                    </div>
                ) : null}
                {confirmElement}
                {error ? (
                    <p role="alert" className="text-sm text-danger-ink">
                        {error}
                    </p>
                ) : null}
            </CardBody>
            <GroupDialog
                open={editing !== null}
                group={typeof editing === "number" ? (clientGroups[editing] ?? null) : null}
                sources={form.sources}
                customLists={form.customLists}
                networks={networks ?? []}
                preset={{
                    categories: dns.dnsListedCategories(form),
                    services: form.services,
                    serviceCategories: form.serviceCategories
                }}
                onClose={() => setEditing(null)}
                onSave={(group) =>
                    setClientGroups((current) =>
                        typeof editing === "number"
                            ? current.map((item, at) => (at === editing ? group : item))
                            : [...current, group]
                    )
                }
            />
        </Card>
    );
}
