"use client";

/**
 * A MikroTik router's DNS: the servers it asks, the names it answers itself, the
 * cache it keeps, DNS over HTTPS, and sending every device's DNS through it. The
 * settings paint from the last answer at once and are read again in the
 * background; a change is sent on its own button and read back.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import * as actions from "./ip-actions";
import { Field } from "../router-field";
import { CacheSection } from "./dns-cache";
import { ReadFailure } from "../read-failure";
import { issueAt, SwitchRow } from "./ip-shared";
import { Globe, Loader2, Plus } from "lucide-react";
import { EntryDialog, EntryRow } from "./dns-entries";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    dnsSettingsSchema,
    CACHE_KIB,
    MAX_TTL,
    type DnsSettings,
    type StaticEntry
} from "@/lib/router/equipment/ros-dns";

type Translate = ReturnType<typeof useTranslations>;

const PROVIDERS = ["off", "cloudflare", "google", "quad9", "custom"] as const;
type Provider = (typeof PROVIDERS)[number];

export function DnsPanel({ routerId }: { routerId: string }) {
    const t = useTranslations("router");
    const read = useVpnRead(
        `router:equipment:dns:${routerId}`,
        () => actions.readDnsAction({ routerId }),
        t("errors.generic")
    );
    const [confirm, confirmElement] = useConfirm();
    const [busy, setBusy] = useState<string | null>(null);
    const [editing, setEditing] = useState<StaticEntry | "new" | null>(null);
    const view = read.data?.view ?? null;

    async function run(key: string, call: () => Promise<{ error?: string }>) {
        setBusy(key);
        const answer = await call().catch(() => ({ error: t("errors.generic") }));
        setBusy(null);
        if (answer.error !== undefined) await confirm({ title: answer.error, alert: true });
        read.reload();
        return answer.error === undefined;
    }

    async function forceNetworks(next: Set<string>, all: boolean) {
        const adding = view?.force.networks.some((one) => next.has(one.id) && !one.forced);
        if (adding) {
            const yes = await confirm({
                title: t("ipServices.force.confirmTitle"),
                description: t("ipServices.force.confirmBody"),
                confirmLabel: t("ipServices.force.confirm")
            });
            if (!yes) return;
        }
        await run("force", () =>
            actions.forceDnsAction({
                routerId,
                enabled: next.size > 0,
                networkIds: all ? [] : [...next]
            })
        );
    }

    async function install() {
        const yes = await confirm({
            title: t("ipServices.authorities.confirmTitle"),
            description: t("ipServices.authorities.confirmBody"),
            confirmLabel: t("ipServices.authorities.confirm")
        });
        if (yes) await run("authorities", () => actions.installAuthoritiesAction({ routerId }));
    }

    async function remove(entry: StaticEntry) {
        const yes = await confirm({
            title: t("ipServices.entries.removeTitle", { name: entry.name }),
            description: t("ipServices.entries.removeBody"),
            confirmLabel: t("remove"),
            danger: true
        });
        if (yes)
            await run(entry.id, () => actions.removeStaticEntryAction({ routerId, id: entry.id }));
    }

    return (
        <ui.Card>
            <ui.CardHeader className="flex min-w-0 flex-row items-center gap-2">
                <Globe className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <ui.CardTitle className="min-w-0 flex-1 truncate">
                    {t("ipServices.dns.title")}
                </ui.CardTitle>
            </ui.CardHeader>
            <ui.CardBody className="flex min-w-0 flex-col gap-5">
                <ReadFailure error={read.error} onRetry={read.reload} />
                {view === null ? (
                    read.error ? null : (
                        <ui.Skeleton className="h-40 w-full" />
                    )
                ) : (
                    <>
                        <SettingsForm
                            key={JSON.stringify({ ...view.settings, cacheUsedKiB: 0 })}
                            routerId={routerId}
                            saved={view.settings}
                            busy={busy === "settings"}
                            authorities={view.authorities}
                            forcing={view.force.networks.some((one) => one.forced)}
                            installing={busy === "authorities"}
                            onInstall={() => void install()}
                            onSave={(input) =>
                                run("settings", () => actions.saveDnsSettingsAction(input))
                            }
                            t={t}
                        />
                        <ForceSection
                            networks={view.force.networks}
                            busy={busy === "force"}
                            onChange={(next, all) => void forceNetworks(next, all)}
                            t={t}
                        />
                        <section className="flex min-w-0 flex-col gap-2">
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <h4 className="min-w-0 flex-1 text-sm font-medium">
                                    {t("ipServices.entries.title")}
                                </h4>
                                <ui.Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setEditing("new")}
                                >
                                    <Plus className="size-4" aria-hidden />
                                    {t("ipServices.entries.add")}
                                </ui.Button>
                            </div>
                            {view.entries.length === 0 ? (
                                <p className="text-sm text-muted-foreground">
                                    {t("ipServices.entries.empty")}
                                </p>
                            ) : (
                                <ul className="flex min-w-0 flex-col divide-y divide-border">
                                    {view.entries.map((entry) => (
                                        <EntryRow
                                            key={entry.id}
                                            entry={entry}
                                            busy={busy === entry.id}
                                            onEdit={() => setEditing(entry)}
                                            onRemove={() => void remove(entry)}
                                            t={t}
                                        />
                                    ))}
                                </ul>
                            )}
                        </section>
                        <CacheSection
                            routerId={routerId}
                            usedKiB={view.settings.cacheUsedKiB}
                            busy={busy === "flush"}
                            onFlush={() =>
                                run("flush", () => actions.flushDnsCacheAction({ routerId }))
                            }
                        />
                    </>
                )}
            </ui.CardBody>
            {editing !== null ? (
                <EntryDialog
                    routerId={routerId}
                    entry={editing === "new" ? null : editing}
                    entries={view?.entries ?? []}
                    busy={busy === "entry"}
                    onClose={() => setEditing(null)}
                    onSave={async (input, id) => {
                        const ok = await run("entry", () =>
                            actions.saveStaticEntryAction(input, id)
                        );
                        if (ok) setEditing(null);
                    }}
                    t={t}
                />
            ) : null}
            {confirmElement}
        </ui.Card>
    );
}

function SettingsForm({
    routerId,
    saved,
    busy,
    authorities,
    forcing,
    installing,
    onInstall,
    onSave,
    t
}: {
    routerId: string;
    saved: DnsSettings;
    busy: boolean;
    authorities: boolean;
    /** Some network's DNS is forced through the router, which then has to answer devices. */
    forcing: boolean;
    installing: boolean;
    onInstall: () => void;
    onSave: (input: unknown) => void;
    t: Translate;
}) {
    const [servers, setServers] = useState(saved.servers.join("\n"));
    const [allowRemote, setAllowRemote] = useState(saved.allowRemote);
    const [cache, setCache] = useState(String(saved.cacheKiB));
    const [maxTtl, setMaxTtl] = useState(String(saved.cacheMaxTtl));
    const [provider, setProvider] = useState<Provider>(saved.doh.provider);
    const [url, setUrl] = useState(saved.doh.provider === "custom" ? saved.doh.url : "");
    const doh = provider === "custom" ? { provider, url } : { provider };
    const list = servers.split(/[\s,]+/).filter(Boolean);
    const parsed = dnsSettingsSchema.safeParse({
        routerId,
        servers: list,
        allowRemote,
        cacheKiB: Number(cache),
        cacheMaxTtl: Number(maxTtl),
        doh
    });
    const issues = parsed.success ? undefined : parsed.error;
    const dirty =
        JSON.stringify([list, allowRemote, Number(cache), Number(maxTtl), doh]) !==
        JSON.stringify([
            saved.servers,
            saved.allowRemote,
            saved.cacheKiB,
            saved.cacheMaxTtl,
            saved.doh
        ]);
    const serversError =
        issues?.issues.find((one) => one.path[0] === "servers") === undefined
            ? ""
            : issueAt(
                  t,
                  issues,
                  issues.issues.find((one) => one.path[0] === "servers")!.path.join(".")
              );
    return (
        <form
            className="flex min-w-0 flex-col gap-3"
            onSubmit={(event) => {
                event.preventDefault();
                if (parsed.success && dirty && !busy) onSave(parsed.data);
            }}
        >
            <p className="min-w-0 text-sm text-muted-foreground">{t("ipServices.dns.intro")}</p>
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <Field
                    id="dns-servers"
                    label={t("ipServices.dns.servers")}
                    hint={
                        saved.dynamicServers.length
                            ? t("ipServices.dns.dynamicServers", {
                                  servers: saved.dynamicServers.join(", ")
                              })
                            : t("ipServices.dns.serversHint")
                    }
                    error={serversError}
                >
                    <ui.Textarea
                        id="dns-servers"
                        className="font-mono"
                        rows={3}
                        value={servers}
                        onChange={(event) => setServers(event.target.value)}
                    />
                </Field>
                <div className="flex min-w-0 flex-col gap-3">
                    <Field
                        id="dns-cache"
                        label={t("ipServices.dns.cacheSize")}
                        hint={t("ipServices.dns.cacheSizeHint", { min: CACHE_KIB.min })}
                        error={issueAt(t, issues, "cacheKiB")}
                    >
                        <ui.Input
                            id="dns-cache"
                            inputMode="numeric"
                            value={cache}
                            onChange={(event) => setCache(event.target.value)}
                        />
                    </Field>
                    <Field
                        id="dns-ttl"
                        label={t("ipServices.dns.maxTtl")}
                        hint={t("ipServices.dns.maxTtlHint", { max: MAX_TTL })}
                        error={issueAt(t, issues, "cacheMaxTtl")}
                    >
                        <ui.Input
                            id="dns-ttl"
                            inputMode="numeric"
                            value={maxTtl}
                            onChange={(event) => setMaxTtl(event.target.value)}
                        />
                    </Field>
                </div>
            </div>
            <SwitchRow
                label={t("ipServices.dns.allowRemote")}
                hint={
                    forcing && allowRemote
                        ? t("ipServices.dns.allowRemoteForced")
                        : t("ipServices.dns.allowRemoteHint")
                }
                value={allowRemote}
                disabled={forcing && allowRemote}
                onChange={setAllowRemote}
            />
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <Field
                    id="dns-doh"
                    label={t("ipServices.dns.doh")}
                    hint={t("ipServices.dns.dohHint")}
                >
                    <ui.Select
                        id="dns-doh"
                        aria-label={t("ipServices.dns.doh")}
                        value={provider}
                        onValueChange={(value) =>
                            setProvider(PROVIDERS.find((one) => one === value) ?? "off")
                        }
                        options={PROVIDERS.map((one) => ({
                            value: one,
                            label: t(`ipServices.dns.providers.${one}`)
                        }))}
                    />
                </Field>
                {provider === "custom" ? (
                    <Field
                        id="dns-doh-url"
                        label={t("ipServices.dns.dohUrl")}
                        error={url ? issueAt(t, issues, "doh.url") : ""}
                    >
                        <ui.Input
                            id="dns-doh-url"
                            className="font-mono"
                            placeholder="https://dns.example.test/dns-query"
                            value={url}
                            onChange={(event) => setUrl(event.target.value)}
                        />
                    </Field>
                ) : null}
            </div>
            {provider !== "off" && !authorities ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border p-3">
                    <p className="min-w-0 flex-1 basis-64 text-sm">
                        {t("ipServices.authorities.missing")}
                    </p>
                    <ui.Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-disabled={installing}
                        onClick={() => !installing && onInstall()}
                    >
                        {installing ? (
                            <Loader2 className="size-4 animate-spin" aria-hidden />
                        ) : null}
                        {t("ipServices.authorities.install")}
                    </ui.Button>
                </div>
            ) : null}
            <div className="flex min-w-0 justify-end">
                <ui.Button
                    type="submit"
                    size="sm"
                    aria-disabled={!parsed.success || !dirty || busy}
                >
                    {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                    {t("save")}
                </ui.Button>
            </div>
        </form>
    );
}

function ForceSection({
    networks,
    busy,
    onChange,
    t
}: {
    networks: { id: string; name: string; cidr: string; forced: boolean }[];
    busy: boolean;
    onChange: (next: Set<string>, all: boolean) => void;
    t: Translate;
}) {
    const forced = new Set(networks.filter((one) => one.forced).map((one) => one.id));
    return (
        <section className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3">
            <SwitchRow
                label={t("ipServices.force.title")}
                hint={
                    networks.length ? t("ipServices.force.hint") : t("ipServices.force.noNetworks")
                }
                value={forced.size > 0}
                disabled={busy || networks.length === 0}
                onChange={(on) =>
                    onChange(on ? new Set(networks.map((one) => one.id)) : new Set(), true)
                }
            />
            {networks.length > 1 && forced.size > 0 ? (
                <ul className="flex min-w-0 flex-col gap-1 ps-1">
                    {networks.map((one) => (
                        <li key={one.id}>
                            <label className="flex min-w-0 items-center gap-2 text-sm">
                                <ui.Checkbox
                                    checked={one.forced}
                                    disabled={busy}
                                    onChange={(event) => {
                                        const next = new Set(forced);
                                        if (event.target.checked) next.add(one.id);
                                        else next.delete(one.id);
                                        onChange(next, next.size === networks.length);
                                    }}
                                />
                                <span className="min-w-0 truncate" title={one.name}>
                                    {one.name}
                                </span>
                                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                                    {one.cidr}
                                </span>
                            </label>
                        </li>
                    ))}
                </ul>
            ) : null}
        </section>
    );
}
