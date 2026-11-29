"use client";

/**
 * A connected assistant's own page, laid out as an API key's is: what it is,
 * its permissions, the databases it reaches, and where it may connect from,
 * with Cancel and Save changes at the foot.
 *
 * The permissions are the API key page's list (`PermissionPicker`) over the
 * connection's MCP scopes, filed under the same areas (`mcpScopeAreas`). What
 * the app holds is what starts ticked; a scope it never asked for is marked
 * and stays off until the person ticks it, and a sensitive one is never
 * ticked by an area's own box. What the page did not offer - the scopes of an
 * app uninstalled since - is kept exactly as it was, here as on the server.
 *
 * Where it may connect from saves on its own, from its dialog, as on the list:
 * it is a rule about the connection, not part of what it may do.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { IpRuleDialog } from "./ip-rule-dialog";
import { ClientLogo } from "@/components/client-logo";
import { FormSection } from "@/components/form-section";
import { mcpScopeAreas } from "@/lib/mcp/scope-areas";
import { useConfirm } from "@/components/confirm-dialog";
import { useMemo, useState, type ReactNode } from "react";
import { RelativeTime } from "@/components/relative-time";
import type { ScopeAbilities } from "@/lib/mcp/abilities";
import type { IpPolicy } from "@/lib/mcp/oauth/ip-policy";
import { scopeLabelKey } from "@/lib/mcp/oauth/scope-labels";
import { ScopeAbilityList } from "@/components/mcp-scope-checklist";
import { PermissionPicker, areaTitle } from "@/components/permission-picker";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { ArrowLeft, Globe, Network, ShieldAlert, Unplug } from "lucide-react";
import { DatabaseReachPicker, type DatabaseOption } from "./database-reach-picker";
import { sameDatabaseReach, type DatabaseReach } from "@/lib/mcp/oauth/database-reach";
import { exceptionIsEmpty, type NetworkException } from "@/lib/mcp/oauth/network-exception";
import { expandScopes, isSensitiveScope, scopeImplies, type McpScope } from "@/lib/mcp/scope-table";
import { changeAppScopesAction, disconnectAppAction, setAppDatabasesAction } from "./connected-app-actions";
import {
    RECENT_MS,
    exceptionSummary,
    holdsDatabases,
    ruleSummary,
    sendNetworkChange,
    withNetwork,
    type ConnectedAppRow
} from "./connected-apps";
import { Badge, Button, cn, settingType } from "@polaris/ui";

const LIST = "/account/assistants";

function sameSet(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false;
    const set = new Set(a);
    return b.every((entry) => set.has(entry));
}

/** The app's own website as it registered it, only when it is a web
 *  address: the value is the app's claim, never a link of another kind. */
function webAddress(value: string | null): string | null {
    if (!value) return null;
    try {
        const url = new URL(value);
        return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
    } catch {
        return null;
    }
}

/** A label and its value, stacked on a phone and side by side past it. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:gap-3">
            <dt className={cn(settingType.hint, "shrink-0 sm:w-32")}>{label}</dt>
            <dd className={cn(settingType.body, "min-w-0 [overflow-wrap:anywhere]")}>{children}</dd>
        </div>
    );
}

export function ConnectionForm({
    app: initial,
    databases,
    abilities,
    restricted,
    canExcept
}: {
    app: ConnectedAppRow;
    /** The databases this person can open, for choosing which the app reaches. */
    databases: readonly DatabaseOption[];
    /** What each scope lets the app do, behind the permissions' info buttons. */
    abilities: ScopeAbilities;
    /** Whether the account's network rules restrict where it may be used from. */
    restricted: boolean;
    /** Whether this person may let the connection past those rules. */
    canExcept: boolean;
}) {
    const t = useTranslations("mcp");
    const ta = useTranslations("account");
    const tc = useTranslations("common");
    const tcomp = useTranslations("components");
    const locale = useLocale();
    const router = useRouter();
    const [confirm, confirmElement] = useConfirm();
    const [app, setApp] = useState(initial);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [network, setNetwork] = useState(false);
    const name = app.name || t("consent.unnamed");

    const offered = app.offered;
    const offeredSet = useMemo(() => new Set<McpScope>(offered), [offered]);
    const holding = useMemo(
        () => offered.filter((scope) => app.scopes.includes(scope)),
        [offered, app.scopes]
    );
    const [selected, setSelected] = useState<McpScope[]>(holding);
    const expand = useMemo(
        () => (scopes: readonly McpScope[]) =>
            expandScopes(scopes).filter((scope) => offeredSet.has(scope)),
        [offeredSet]
    );
    const effective = useMemo(() => expand(selected), [expand, selected]);
    const unrequested = useMemo(() => new Set(app.unrequested), [app.unrequested]);
    const areas = useMemo(
        () =>
            mcpScopeAreas(offered, ta("apiKeys.scopes.other")).map((area) => ({
                ...area,
                title: areaTitle(ta, area.title)
            })),
        [offered, ta]
    );

    // Only ids the person can open now are drawn, and only those are kept.
    const openable = useMemo(() => new Set(databases.map((entry) => entry.id)), [databases]);
    const initialReach = useMemo<DatabaseReach>(
        () => app.databaseIds && app.databaseIds.filter((id) => openable.has(id)),
        [app.databaseIds, openable]
    );
    const [reach, setReach] = useState<DatabaseReach>(initialReach);
    const showDatabases = holdsDatabases(effective);
    const chosenReach = sameDatabaseReach(reach, initialReach) ? app.databaseIds : reach;

    const scopesChanged = !sameSet(effective, holding);
    const reachChanged = showDatabases && !sameDatabaseReach(chosenReach, app.databaseIds);
    const empty = effective.length === 0;
    const recent =
        app.lastUsedAt !== null && Date.now() - new Date(app.lastUsedAt).getTime() < RECENT_MS;

    async function save() {
        setBusy(true);
        setError(null);
        // What the page did not offer is kept as it was.
        const scopes = [...effective, ...app.scopes.filter((scope) => !offeredSet.has(scope))];
        if (scopesChanged) {
            const result = await changeAppScopesAction({ id: app.id, scopes }).catch(() => ({
                error: t("connectedApps.changeFailed"),
                scopes: undefined
            }));
            if (result.error || !result.scopes) {
                setBusy(false);
                setError(result.error ?? t("connectedApps.changeFailed"));
                return;
            }
            const held = result.scopes;
            setApp((current) => ({ ...current, scopes: held }));
        }
        if (reachChanged) {
            const result = await setAppDatabasesAction({ id: app.id, databaseIds: chosenReach }).catch(
                () => ({ error: t("connectedApps.databases.failed"), databaseIds: undefined })
            );
            if (result.error || result.databaseIds === undefined) {
                // The permissions, when they changed, did save: the page stays
                // so the databases can be tried again.
                setBusy(false);
                setError(result.error ?? t("connectedApps.databases.failed"));
                router.refresh();
                return;
            }
        }
        router.push(LIST);
        router.refresh();
    }

    async function disconnect() {
        const ok = await confirm({
            title: t("connectedApps.disconnectTitle", { app: name }),
            description: t("connectedApps.disconnectDescription"),
            confirmLabel: t("connectedApps.disconnect"),
            danger: true
        });
        if (!ok) return;
        setBusy(true);
        setError(null);
        const result = await disconnectAppAction(app.id).catch(() => ({
            error: t("connectedApps.failed")
        }));
        if (result.error) {
            setBusy(false);
            setError(result.error);
            return;
        }
        router.push(LIST);
        router.refresh();
    }

    async function saveNetwork(policy: IpPolicy, exception: NetworkException) {
        setNetwork(false);
        setError(null);
        const before = app;
        setApp((current) => withNetwork(current, policy, exception));
        const result = await sendNetworkChange(before, policy, exception, {
            ip: t("connectedApps.ip.failed"),
            exception: t("connectedApps.exception.failed")
        });
        if (result.error) {
            // The address rule, when it saved, stays; anything else goes back.
            setApp((current) =>
                result.policySaved
                    ? { ...current, networkException: before.networkException }
                    : before
            );
            setError(result.error);
        }
        router.refresh();
    }

    return (
        <>
            <div className="flex min-w-0 items-start gap-3">
                <ClientLogo brand={app.brand} name={name} />
                <div className="flex min-w-0 flex-col gap-1">
                    <h1 className="truncate text-[1.0625rem] font-semibold tracking-tight" title={name}>
                        {name}
                    </h1>
                    <p className={cn(settingType.body, "text-muted-foreground")}>
                        {t("connectedApps.page.intro")}
                    </p>
                </div>
            </div>

            <FormSection title={t("connectedApps.page.what.title")} hint={t("connectedApps.page.what.hint")}>
                <dl className="flex flex-col gap-2">
                    <Fact label={t("connectedApps.page.what.name")}>{name}</Fact>
                    {app.redirectHost ? (
                        <Fact label={t("connectedApps.page.what.returnsTo")}>
                            <code className={cn(settingType.small, "font-mono")}>{app.redirectHost}</code>
                        </Fact>
                    ) : null}
                    {webAddress(app.clientUri) ? (
                        <Fact label={t("connectedApps.page.what.website")}>
                            <a
                                href={webAddress(app.clientUri) ?? undefined}
                                target="_blank"
                                rel="noopener noreferrer nofollow"
                                className="underline underline-offset-2"
                            >
                                {app.clientUri}
                            </a>
                        </Fact>
                    ) : null}
                    <Fact label={t("connectedApps.page.what.connected")}>
                        <RelativeTime iso={app.createdAt} />
                    </Fact>
                    <Fact label={t("connectedApps.page.what.lastUsed")}>
                        <span className="flex min-w-0 items-start gap-1.5">
                            <span
                                className={cn(
                                    "mt-1.5 size-2 shrink-0 rounded-full",
                                    recent ? "bg-success" : "bg-muted-foreground/40"
                                )}
                                aria-hidden
                            />
                            <span className="min-w-0">
                                {app.lastUsedAt
                                    ? app.lastUsedIp
                                        ? t.rich("connectedApps.page.what.usedFrom", {
                                              time: <RelativeTime key="time" iso={app.lastUsedAt} />,
                                              ip: app.lastUsedIp
                                          })
                                        : <RelativeTime iso={app.lastUsedAt} />
                                    : t("connectedApps.neverUsed")}
                                {" - "}
                                {recent ? t("connectedApps.recent") : t("connectedApps.idle")}
                            </span>
                        </span>
                    </Fact>
                </dl>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                    <p className={settingType.hint}>{t("connectedApps.disconnectDescription")}</p>
                    <Button
                        variant="outline"
                        size="sm"
                        className="hover:text-danger"
                        disabled={busy}
                        onClick={() => void disconnect()}
                    >
                        <Unplug className="size-3.5" aria-hidden />
                        {t("connectedApps.disconnect")}
                    </Button>
                </div>
            </FormSection>

            <FormSection title={ta("apiKeys.form.permissions.title")} hint={t("connectedApps.editHint")}>
                <PermissionPicker<McpScope>
                    areas={areas}
                    selected={selected}
                    onChange={setSelected}
                    expand={expand}
                    implies={scopeImplies}
                    label={(scope) => t(scopeLabelKey(scope))}
                    bulkSkips={isSensitiveScope}
                    badges={(scope) =>
                        isSensitiveScope(scope) ? (
                            <Badge variant="warning" title={t("consent.sensitiveHint")}>
                                {t("consent.sensitive")}
                            </Badge>
                        ) : null
                    }
                    note={(scope) =>
                        unrequested.has(scope) ? (
                            <span className={cn(settingType.hint, "block")}>
                                {t("connectedApps.notRequested")}
                            </span>
                        ) : null
                    }
                    explain={{
                        label: (scope) =>
                            t("consent.abilitiesShow", { scope: t(scopeLabelKey(scope)) }),
                        render: (scope) => (
                            <ScopeAbilityList
                                scope={scope}
                                abilities={abilities[scope] ?? []}
                                className="ms-6"
                            />
                        )
                    }}
                    emptyText={t("connectedApps.page.noneOffered")}
                />
                {empty ? <p className={settingType.error}>{t("connectedApps.pickOne")}</p> : null}
                {showDatabases ? (
                    <DatabaseReachPicker databases={databases} reach={reach} onChange={setReach} />
                ) : null}
            </FormSection>

            <FormSection title={t("connectedApps.ip.edit")} hint={t("connectedApps.ip.hint")}>
                <div className="flex flex-col gap-1.5">
                    <p className={cn(settingType.body, "flex min-w-0 items-start gap-1.5")}>
                        <Network className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                        <span className="min-w-0 [overflow-wrap:anywhere]">{ruleSummary(t, app)}</span>
                    </p>
                    {!exceptionIsEmpty(app.networkException) ? (
                        <p className={cn(settingType.body, "flex min-w-0 items-start gap-1.5")}>
                            <Globe className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                            <span className="min-w-0 [overflow-wrap:anywhere]">
                                {t("connectedApps.exception.summary", {
                                    places: exceptionSummary(t, tcomp, locale, app.networkException)
                                })}
                            </span>
                        </p>
                    ) : null}
                    {app.lastRefusedAt ? (
                        <p className={cn(settingType.small, "flex min-w-0 items-start gap-1.5 text-warning-ink")}>
                            <ShieldAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
                            <span className="min-w-0 [overflow-wrap:anywhere]">
                                {t.rich("connectedApps.ip.refused", {
                                    time: <RelativeTime key="time" iso={app.lastRefusedAt} />,
                                    ip: app.lastRefusedIp ?? t("connectedApps.ip.unknownIp")
                                })}
                            </span>
                        </p>
                    ) : null}
                </div>
                <Button variant="outline" size="sm" className="w-fit" onClick={() => setNetwork(true)}>
                    <Network className="size-3.5" aria-hidden />
                    {t("connectedApps.page.changeWhere")}
                </Button>
            </FormSection>

            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}

            <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap justify-end gap-2 border-t border-border bg-background px-1 py-3">
                <Button variant="ghost" onClick={() => router.push(LIST)}>
                    {tc("actions.cancel")}
                </Button>
                <Button
                    onClick={() => void save()}
                    disabled={busy || empty || (!scopesChanged && !reachChanged)}
                >
                    {busy ? tc("actions.saving") : ta("apiKeys.form.saveChanges")}
                </Button>
            </div>

            {network ? (
                <IpRuleDialog
                    name={name}
                    current={app.ipPolicy}
                    approvedIp={app.approvedIp}
                    exception={app.networkException}
                    restricted={restricted}
                    canExcept={canExcept}
                    onCancel={() => setNetwork(false)}
                    onSave={(policy, exception) => void saveNetwork(policy, exception)}
                />
            ) : null}
            {confirmElement}
        </>
    );
}

/** The way back to the list, drawn by the page before the form is read. */
export function BackToList() {
    const t = useTranslations("mcp");
    return (
        <Link
            data-swipe-back
            href={LIST}
            className={cn(settingType.small, "flex w-fit items-center gap-1 text-muted-foreground no-underline transition-colors hover:text-foreground")}
        >
            <ArrowLeft className="size-3.5" />
            {t("page.title")}
        </Link>
    );
}
