"use client";

/**
 * Every service that can be blocked, by group: a switch for each one and one for
 * the whole group. Groups are closed until opened or searched, so a catalog of
 * hundreds draws only what is being looked at.
 */

import { useState } from "react";
import { Input, Switch } from "@polaris/ui";
import * as dns from "@/lib/dns-blocker/settings";
import { ChevronDown, ChevronRight } from "lucide-react";
import { DnsServiceMark } from "@/components/dns-service-mark";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useGroupName, useServiceCatalog } from "./service-catalog";

export function ServicesPicker({
    services,
    categories,
    onServices,
    onCategories
}: {
    services: readonly string[];
    categories: readonly string[];
    onServices: (next: string[]) => void;
    onCategories: (next: string[]) => void;
}) {
    const t = useTranslations("dnsBlocker");
    const catalog = useServiceCatalog();
    const groupName = useGroupName();
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState<readonly string[]>([]);
    const needle = query.trim().toLowerCase();

    const known: readonly string[] = dns.DNS_SERVICE_GROUPS;
    const groups = [
        ...new Set([...known, ...catalog.services.map((service) => service.group), ...categories])
    ]
        .map((group) => {
            const all = catalog.services.filter((service) => service.group === group);
            const whole = groupName(group).toLowerCase().includes(needle);
            const shown = (
                needle && !whole
                    ? all.filter((service) => service.name.toLowerCase().includes(needle))
                    : all
            )
                .slice()
                .sort((a, b) => a.name.localeCompare(b.name));
            return { group, all, shown };
        })
        .filter(({ group, all, shown }) =>
            needle ? shown.length > 0 : all.length > 0 || categories.includes(group)
        );

    const toggle = (list: readonly string[], id: string, on: boolean) =>
        on ? [...list, id] : list.filter((item) => item !== id);

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <Input
                type="search"
                value={query}
                placeholder={t("services.search")}
                aria-label={t("services.search")}
                onChange={(event) => setQuery(event.target.value)}
                // Inside a dialog's form, Enter would save it mid-search.
                onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
            />
            {groups.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("services.none")}</p>
            ) : null}
            {groups.map(({ group, all, shown }) => {
                const blocked = categories.includes(group);
                const expanded = Boolean(needle) || open.includes(group);
                const picked = all.filter((service) => services.includes(service.id)).length;
                const name = groupName(group);
                return (
                    <section key={group} className="flex min-w-0 flex-col gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <button
                                type="button"
                                aria-expanded={expanded}
                                onClick={() =>
                                    setOpen(toggle(open, group, !open.includes(group)))
                                }
                                className="flex min-w-0 flex-[1_1_10rem] items-center gap-1 text-start text-sm font-medium"
                            >
                                {expanded ? (
                                    <ChevronDown aria-hidden className="size-4 shrink-0" />
                                ) : (
                                    <ChevronRight aria-hidden className="size-4 shrink-0" />
                                )}
                                <span className="truncate" title={name}>
                                    {name}
                                </span>
                                <span className="shrink-0 text-xs font-normal text-muted-foreground">
                                    {blocked
                                        ? t("services.allBlocked")
                                        : t("services.count", { picked, total: all.length })}
                                </span>
                            </button>
                            <label className="flex shrink-0 items-center gap-2 text-sm">
                                <span>{t("services.blockAll")}</span>
                                <Switch
                                    checked={blocked}
                                    aria-label={t("services.blockGroup", { name })}
                                    onChange={(on: boolean) =>
                                        onCategories(toggle(categories, group, on))
                                    }
                                />
                            </label>
                        </div>
                        {expanded ? (
                            <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
                                {shown.map((service) => (
                                    <label
                                        key={service.id}
                                        className="flex min-w-0 items-center gap-2 text-sm"
                                    >
                                        <Switch
                                            checked={blocked || services.includes(service.id)}
                                            disabled={blocked}
                                            onChange={(on: boolean) =>
                                                onServices(toggle(services, service.id, on))
                                            }
                                        />
                                        <DnsServiceMark id={service.id} icon={service.icon} />
                                        <span className="truncate" title={service.name}>
                                            {service.name}
                                        </span>
                                    </label>
                                ))}
                            </div>
                        ) : null}
                    </section>
                );
            })}
        </div>
    );
}
