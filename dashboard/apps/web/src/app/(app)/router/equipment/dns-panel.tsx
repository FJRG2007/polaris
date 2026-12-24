"use client";

/**
 * A MikroTik router's DNS, laid out like the Network filter's settings: a card
 * for who the router asks, one for encrypting those lookups, one for the cache,
 * one for who may ask it, then the names it answers itself and the cache as it
 * stands. The settings are one draft with one Save; they paint from the last
 * answer at once and are read again in the background.
 */

import * as reads from "../reads";
import * as ui from "@polaris/ui";
import { Loader2 } from "lucide-react";
import * as actions from "./ip-actions";
import { Field } from "../router-field";
import { TtlField } from "./dns-fields";
import { CacheSection } from "./dns-cache";
import { ReadFailure } from "../read-failure";
import { useState, type ReactNode } from "react";
import { issueAt, SwitchRow } from "./ip-shared";
import { RowsEditor } from "@/components/rows-editor";
import { EntryDialog } from "./dns-entries";
import { EntriesCard } from "./dns-entries-table";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    normalizeResolver,
    RESOLVER_PRESETS,
    resolverIssue
} from "@/lib/router/equipment/dns-units";
import {
    dnsSettingsSchema,
    CACHE_KIB,
    MAX_SERVERS,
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
        () => reads.readDnsAction({ routerId }),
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
        <div className="flex min-w-0 flex-col gap-4">
            <p className="min-w-0 text-sm text-muted-foreground">{t("ipServices.dns.intro")}</p>
            <ReadFailure error={read.error} onRetry={read.reload} />
            {view === null ? (
                read.error ? null : (
                    <>
                        <ui.Skeleton className="h-48 w-full" />
                        <ui.Skeleton className="h-32 w-full" />
                        <ui.Skeleton className="h-56 w-full" />
                    </>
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
                    <ForceCard
                        networks={view.force.networks}
                        busy={busy === "force"}
                        onChange={(next, all) => void forceNetworks(next, all)}
                        t={t}
                    />
                    <EntriesCard
                        entries={view.entries}
                        busy={busy}
                        onAdd={() => setEditing("new")}
                        onEdit={setEditing}
                        onRemove={(entry) => void remove(entry)}
                        t={t}
                    />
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
        </div>
    );
}

/** A titled card holding one part of the DNS settings. */
function Part({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
    return (
        <ui.Card>
            <ui.CardHeader>
                <ui.CardTitle>{title}</ui.CardTitle>
                {intro ? <p className="text-xs text-muted-foreground">{intro}</p> : null}
            </ui.CardHeader>
            <ui.CardBody className="flex min-w-0 flex-col gap-3">{children}</ui.CardBody>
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
    const [servers, setServers] = useState<string[]>(saved.servers);
    const [allowRemote, setAllowRemote] = useState(saved.allowRemote);
    const [cacheKiB, setCacheKiB] = useState(saved.cacheKiB);
    const [maxTtl, setMaxTtl] = useState(saved.cacheMaxTtl);
    const [provider, setProvider] = useState<Provider>(saved.doh.provider);
    const [url, setUrl] = useState(saved.doh.provider === "custom" ? saved.doh.url : "");
    const doh = provider === "custom" ? { provider, url } : { provider };
    const list = servers.map(normalizeResolver).filter(Boolean);
    const parsed = dnsSettingsSchema.safeParse({
        routerId,
        servers: list,
        allowRemote,
        cacheKiB,
        cacheMaxTtl: maxTtl,
        doh
    });
    const issues = parsed.success ? undefined : parsed.error;
    const before = (at: number) => servers.filter((_, other) => other < at);
    const rowProblem = servers.some((one, at) => resolverIssue(one, before(at)) !== null);
    const dirty =
        JSON.stringify([list, allowRemote, cacheKiB, maxTtl, doh]) !==
        JSON.stringify([
            saved.servers,
            saved.allowRemote,
            saved.cacheKiB,
            saved.cacheMaxTtl,
            saved.doh
        ]);
    const ready = parsed.success && !rowProblem && dirty && !busy;
    const isSet = (preset: readonly string[]) =>
        list.length === preset.length && preset.every((one) => list.includes(one));
    return (
        <form
            className="flex min-w-0 flex-col gap-4"
            onSubmit={(event) => {
                event.preventDefault();
                if (ready && parsed.success) onSave(parsed.data);
            }}
        >
            <Part title={t("ipServices.dns.servers")} intro={t("ipServices.dns.serversIntro")}>
                <div
                    className="flex min-w-0 flex-wrap items-center gap-2"
                    role="group"
                    aria-label={t("ipServices.dns.presets")}
                >
                    <span className="text-xs text-muted-foreground">
                        {t("ipServices.dns.presets")}
                    </span>
                    {RESOLVER_PRESETS.map((preset) => (
                        <ui.Button
                            key={preset.id}
                            type="button"
                            size="sm"
                            variant={isSet(preset.servers) ? "primary" : "outline"}
                            aria-pressed={isSet(preset.servers)}
                            onClick={() => setServers([...preset.servers])}
                        >
                            {t(`ipServices.dns.providers.${preset.id}`)}
                        </ui.Button>
                    ))}
                </div>
                <RowsEditor
                    values={servers}
                    onChange={setServers}
                    max={MAX_SERVERS}
                    placeholder="9.9.9.9"
                    addLabel={t("ipServices.dns.addServer")}
                    removeLabel={t("remove")}
                    rowLabel={(number) => t("ipServices.dns.serverRow", { number })}
                    issueOf={(value, at) => {
                        const issue = resolverIssue(value, before(at));
                        return issue ? t(`ipServices.fieldErrors.${issue}`) : null;
                    }}
                />
                {servers.length === 0 ? (
                    <p className="text-xs text-muted-foreground">{t("ipServices.dns.noServers")}</p>
                ) : null}
                {saved.dynamicServers.length > 0 ? (
                    <p className="min-w-0 break-words text-xs text-muted-foreground">
                        {t("ipServices.dns.dynamicServers", {
                            servers: saved.dynamicServers.join(", ")
                        })}
                    </p>
                ) : null}
            </Part>
            <Part title={t("ipServices.dns.doh")} intro={t("ipServices.dns.dohHint")}>
                <ui.RadioGroup
                    value={provider}
                    onValueChange={setProvider}
                    aria-label={t("ipServices.dns.doh")}
                    options={PROVIDERS.map((one) => ({
                        value: one,
                        label: t(`ipServices.dns.providers.${one}`)
                    }))}
                />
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
            </Part>
            <Part title={t("ipServices.dns.cacheTitle")} intro={t("ipServices.dns.cacheIntro")}>
                <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="flex min-w-0 flex-col gap-1">
                        <span className="text-sm font-medium">{t("ipServices.dns.cacheSize")}</span>
                        <ui.SizeField
                            value={cacheKiB}
                            stored="KB"
                            min={CACHE_KIB.min}
                            max={CACHE_KIB.max}
                            aria-label={t("ipServices.dns.cacheSize")}
                            onChange={setCacheKiB}
                        />
                        <p className="text-xs text-muted-foreground">
                            {t("ipServices.dns.cacheSizeHint")}
                        </p>
                    </div>
                    <TtlField
                        id="dns-ttl"
                        label={t("ipServices.dns.maxTtl")}
                        hint={t("ipServices.dns.maxTtlHint")}
                        error={issueAt(t, issues, "cacheMaxTtl")}
                        value={maxTtl}
                        onChange={setMaxTtl}
                    />
                </div>
            </Part>
            <Part title={t("ipServices.dns.accessTitle")}>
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
            </Part>
            <ui.FloatingSaveBar status={dirty ? t("ipServices.unsaved") : null}>
                <ui.Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-disabled={!dirty || busy}
                    onClick={() => {
                        if (!dirty || busy) return;
                        setServers(saved.servers);
                        setAllowRemote(saved.allowRemote);
                        setCacheKiB(saved.cacheKiB);
                        setMaxTtl(saved.cacheMaxTtl);
                        setProvider(saved.doh.provider);
                        setUrl(saved.doh.provider === "custom" ? saved.doh.url : "");
                    }}
                >
                    {t("discard")}
                </ui.Button>
                <ui.Button type="submit" size="sm" aria-disabled={!ready}>
                    {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                    {t("save")}
                </ui.Button>
            </ui.FloatingSaveBar>
        </form>
    );
}

function ForceCard({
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
        <Part title={t("ipServices.dns.forceTitle")}>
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
        </Part>
    );
}
