"use client";

/**
 * The Network filter's Lists: the blocklists it follows, your own allow and block
 * rules, services blocked by name or by group, and the hours of each list.
 */

import { Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import {
    Badge,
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
    Input,
    Select,
    Switch,
    TimeZoneSelect,
    useResetOnOpen
} from "@polaris/ui";
import * as dns from "@/lib/dns-blocker/settings";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceKey } from "@/lib/i18n/types";
import { DnsRulesEditor } from "./rules-editor";
import { DnsReputationCard } from "./reputation-card";
import { useDnsBlocker, useField } from "./dns-blocker-context";
import { DnsSaveBar } from "./save-bar";
import { DnsLookupCard } from "./lookup-card";
import { ServicesPicker } from "./services-picker";
import { ScheduleEditor } from "./schedule-editor";

export function DnsListsSection() {
    const t = useTranslations("dnsBlocker");
    const [sources, setSources] = useField("sources");
    const [customLists, setCustomLists] = useField("customLists");
    const [services, setServices] = useField("services");
    const [serviceCategories, setServiceCategories] = useField("serviceCategories");
    const { clientGroups } = useDnsBlocker().form;
    const [schedules, setSchedules] = useField("schedules");
    const [timeZone, setTimeZone] = useField("timeZone");
    const [addingList, setAddingList] = useState(false);
    const listsFull = customLists.length >= dns.DNS_LIMITS.customLists;
    const { checks, status } = useDnsBlocker();
    const { badAllow, badDeny, tooMany } = checks;
    const listed = dns.dnsSchedulableLists({
        sources,
        customLists,
        services,
        serviceCategories,
        clientGroups
    });

    return (
        <div className="flex flex-col gap-4">
            {status?.state === "blocking" ? <DnsLookupCard /> : null}
            <Card>
                <CardHeader>
                    <CardTitle>{t("lists.title")}</CardTitle>
                    <p className="text-xs text-muted-foreground">{t("lists.intro")}</p>
                </CardHeader>
                <CardBody className="flex flex-col gap-4">
                    {dns.DNS_CATEGORIES.map((category) => {
                        const offered = dns.DNS_LIST_SOURCES.filter(
                            (source) => source.category === category
                        );
                        if (offered.length === 0) return null;
                        return (
                            <div key={category} className="flex flex-col gap-2">
                                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                    {t(`categories.${category}`)}
                                </h4>
                                {offered.map((source) => (
                                    <label
                                        key={source.id}
                                        className="flex min-w-0 items-center justify-between gap-3 text-sm"
                                    >
                                        <span className="truncate" title={source.url}>
                                            {t(
                                                `sources.${source.id}` as NamespaceKey<"dnsBlocker">
                                            )}
                                        </span>
                                        <Switch
                                            checked={sources.includes(source.id)}
                                            aria-label={t(
                                                `sources.${source.id}` as NamespaceKey<"dnsBlocker">
                                            )}
                                            onChange={(on) =>
                                                setSources((current) =>
                                                    on
                                                        ? [...current, source.id]
                                                        : current.filter((id) => id !== source.id)
                                                )
                                            }
                                        />
                                    </label>
                                ))}
                            </div>
                        );
                    })}
                    <div className="flex flex-col gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                {t("lists.custom")}
                            </h4>
                            <Button
                                size="sm"
                                disabled={listsFull}
                                title={listsFull ? t("devices.full") : undefined}
                                onClick={() => setAddingList(true)}
                            >
                                <Plus className="size-4" />
                                {t("lists.add")}
                            </Button>
                        </div>
                        {customLists.map((list, index) => (
                            <div
                                key={`${list.url}-${index}`}
                                className="flex min-w-0 items-center gap-2 text-sm"
                            >
                                <span className="min-w-0 flex-1 truncate" title={list.url}>
                                    {list.url}
                                </span>
                                <Badge variant="neutral">{t(`categories.${list.category}`)}</Badge>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={t("lists.remove")}
                                    title={t("lists.remove")}
                                    onClick={() =>
                                        setCustomLists((current) =>
                                            current.filter((_, at) => at !== index)
                                        )
                                    }
                                >
                                    <Trash2 />
                                </Button>
                            </div>
                        ))}
                    </div>
                </CardBody>
            </Card>

            <ListDialog
                open={addingList}
                onClose={() => setAddingList(false)}
                onAdd={(list) => setCustomLists((current) => [...current, list])}
            />
            <DnsRulesEditor />
            {badAllow.length > 0 || badDeny.length > 0 || tooMany ? (
                <p className="text-xs text-danger">
                    {tooMany
                        ? t("validation.tooMany", { max: dns.DNS_LIMITS.rules })
                        : `${t("validation.invalidRule")} ${[...badAllow, ...badDeny].slice(0, 3).join(", ")}`}
                </p>
            ) : null}

            <DnsReputationCard />

            <Card>
                <CardHeader>
                    <CardTitle>{t("services.title")}</CardTitle>
                    <p className="text-xs text-muted-foreground">{t("services.intro")}</p>
                </CardHeader>
                <CardBody>
                    <ServicesPicker
                        services={services}
                        categories={serviceCategories}
                        onServices={setServices}
                        onCategories={setServiceCategories}
                    />
                </CardBody>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle>{t("schedules.title")}</CardTitle>
                    <p className="text-xs text-muted-foreground">{t("schedules.intro")}</p>
                </CardHeader>
                <CardBody>
                    <ScheduleEditor
                        schedules={schedules}
                        lists={listed}
                        max={dns.DNS_LIMITS.schedules}
                        empty={t("schedules.empty")}
                        onChange={(next) => setSchedules(next)}
                    >
                        <div className="flex min-w-0 flex-col gap-1 text-sm">
                            <span aria-hidden>{t("schedules.zone")}</span>
                            <TimeZoneSelect
                                className="w-full sm:w-64"
                                value={timeZone}
                                aria-label={t("schedules.zone")}
                                onValueChange={setTimeZone}
                            />
                        </div>
                    </ScheduleEditor>
                </CardBody>
            </Card>
            <DnsSaveBar />
        </div>
    );
}

/** A blocklist of your own: where it is downloaded from and what it blocks. */
function ListDialog({
    open,
    onClose,
    onAdd
}: {
    open: boolean;
    onClose: () => void;
    onAdd: (list: dns.DnsCustomList) => void;
}) {
    const t = useTranslations("dnsBlocker");
    const [listUrl, setListUrl] = useState("");
    const [listCategory, setListCategory] = useState<dns.DnsCategory>("ads");
    useResetOnOpen(open, () => {
        setListUrl("");
        setListCategory("ads");
    });
    const newList = dns.dnsCustomListSchema.safeParse({ url: listUrl, category: listCategory });
    const wrong = listUrl.trim() !== "" && !newList.success;

    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (!newList.success) return;
        onAdd(newList.data);
        setListUrl("");
        onClose();
    };

    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("lists.addTitle")}</DialogTitle>
                    <DialogDescription>{t("lists.intro")}</DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-3" onSubmit={submit}>
                    <Input
                        autoFocus
                        value={listUrl}
                        placeholder="https://example.com/blocklist.txt"
                        aria-label={t("lists.url")}
                        aria-invalid={wrong}
                        onChange={(event) => setListUrl(event.target.value)}
                    />
                    <Select
                        value={listCategory}
                        aria-label={t("lists.category")}
                        onValueChange={(value) => setListCategory(value as dns.DnsCategory)}
                        options={dns.DNS_CATEGORIES.map((category) => ({
                            value: category,
                            label: t(`categories.${category}`)
                        }))}
                    />
                    {wrong ? (
                        <p className="text-xs text-danger">{t("validation.invalidUrl")}</p>
                    ) : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {t("devices.cancel")}
                        </Button>
                        <Button type="submit" disabled={!newList.success}>
                            {t("lists.add")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
