"use client";

/**
 * The keys an account holds, as a table.
 *
 * It was a stack of cards, which is the right shape for three keys and the wrong
 * one for fourteen: every row a different height, the dates in prose, and the
 * one question people actually open this page with - *is this key still being
 * used* - answerable only by reading each card in turn. A table puts the same
 * facts in columns that line up, so a key that expires next week or has not been
 * touched since April is found by scanning down rather than by reading.
 *
 * What each column is for is worth stating, because none of them is decoration:
 *
 * - **The key itself** is shown as its two visible halves. The prefix is what
 *   Polaris looks it up by; the last characters are what somebody matches
 *   against the value in their password manager. The secret is never shown
 *   again, so this is the only way to answer "which row is the key my deploy is
 *   using".
 * - **Environment** is a label its owner sorts by, and says so plainly rather
 *   than implying a separate Polaris behind it.
 * - **App** is where a key came from - a token minted in an app's settings is
 *   listed and revoked there, and this is so it can be recognized here.
 * - **Calls today** is the difference between a key that answered one request in
 *   April and one answering a thousand an hour. Both used to read "last used".
 * - **Compromised** is not implemented, and says so, because a column that
 *   silently reads "no" for everything is a promise nobody made.
 *
 * The filters run over the rows the page already has - see `api-keys-filter` -
 * so narrowing the list is instant and asks the server nothing.
 *
 * Making a key and changing one happen on pages of their own rather than in a
 * dialog over this one - see `key-form`. What a key may do is too large a
 * decision for a modal, and an address is something you can go back to.
 */

import Link from "next/link";
import { useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/confirm-dialog";
import { RelativeTime } from "@/components/relative-time";
import { useDisplayFormat } from "@/components/display-format";
import type { NamespaceKey, NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ApiKeyView } from "@polaris/auth";
import { deleteApiKeyAction, deleteApiKeysAction, revokeApiKeyAction, toggleApiKeyAction } from "./actions";
import { SelectionBar } from "@/components/selection-bar";
import { Ban, BarChart3, BookOpen, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { API_KEY_ENVIRONMENTS, describeDevice, type ApiKeyEnvironment } from "@polaris/core";
import * as list from "./api-keys-filter";
import {
    Badge,
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    Input,
    Select,
    Switch,
    cn,
    Checkbox,
    useRowSelection,
    settingType,
    removingRow
} from "@polaris/ui";

/** The one line that says a key is narrower than it looks, or nothing when it is
 *  not. A key restricted to an address or a client and showing no sign of it is a
 *  key somebody will spend an afternoon debugging. */
function describeLimits(key: ApiKeyView, t: Translate): string | null {
    const addresses =
        key.allowedCidrs.length + key.allowedCountries.length + key.allowedContinents.length;
    const parts: string[] = [];
    if (addresses > 0) parts.push(t("apiKeys.list.limits.addresses", { count: addresses }));
    if (key.allowedUserAgents.length > 0) {
        parts.push(t("apiKeys.list.limits.allowed", { count: key.allowedUserAgents.length }));
    }
    if (key.deniedUserAgents.length > 0) {
        parts.push(t("apiKeys.list.limits.blocked", { count: key.deniedUserAgents.length }));
    }
    // A list of counts, one per kind of rule, in the order they are set.
    return parts.length > 0 ? parts.join(", ") : null;
}

type Translate = NamespaceTranslator<"account">;

/** Each environment's name on screen. */
const ENVIRONMENT_KEYS: Readonly<Record<ApiKeyEnvironment, NamespaceKey<"account">>> = {
    production: "apiKeys.environments.production",
    development: "apiKeys.environments.development"
};

/** The list's sort and expiry choices, named. */
const SORT_KEYS: Readonly<Record<list.KeySort, NamespaceKey<"account">>> = {
    "created-desc": "apiKeys.list.sorts.createdDesc",
    "created-asc": "apiKeys.list.sorts.createdAsc",
    "used-desc": "apiKeys.list.sorts.usedDesc",
    "usage-desc": "apiKeys.list.sorts.usageDesc",
    "name-asc": "apiKeys.list.sorts.nameAsc"
};

function expiryLabel(value: list.ExpiryFilter, t: Translate): string {
    if (value === "soon") return t("apiKeys.list.expiry.soon", { days: list.EXPIRING_SOON_DAYS });
    return t(`apiKeys.list.expiry.${value}` as const);
}

/** An environment's name, or the stored value when it is one this version does not know. */
function environmentLabel(environment: string, t: Translate): string {
    const key = ENVIRONMENT_KEYS[environment as ApiKeyEnvironment];
    return key ? t(key) : environment;
}

export function ApiKeysView({ keys: served }: { keys: ApiKeyView[] }) {
    const router = useRouter();
    // The rows as this screen last drew them, so a switch flips at once and is
    // put back when the server refuses. Replaced whenever the server sends new
    // ones.
    const [keys, setKeys] = useState(served);
    const [from, setFrom] = useState(served);
    if (from !== served) {
        setFrom(served);
        setKeys(served);
    }
    const format = useDisplayFormat();
    const t = useTranslations("account");
    const [confirm, confirmElement] = useConfirm();
    const [filters, setFilters] = useState<list.KeyFilters>(list.NO_FILTERS);
    const [leavingId, setLeavingId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const apps = useMemo(() => list.appsInKeys(keys), [keys]);
    const shown = useMemo(() => list.filterKeys(keys, filters), [keys, filters]);
    const narrowed = shown.length !== keys.length;
    const shownIds = useMemo(() => shown.map((key) => key.id), [shown]);
    const selection = useRowSelection(shownIds);
    const [bulkBusy, setBulkBusy] = useState(false);

    // One write for every chosen key; the rows leave at once and any the server
    // kept come back.
    async function removeChosen() {
        const ids = selection.chosen;
        if (ids.length === 0) return;
        const ok = await confirm({
            title: t("apiKeys.list.bulkDeleteTitle", { count: ids.length }),
            description: t("apiKeys.list.deleteDescription"),
            confirmLabel: t("apiKeys.list.delete"),
            danger: true
        });
        if (!ok) return;
        const previous = keys;
        setKeys(keys.filter((row) => !ids.includes(row.id)));
        setError(null);
        setBulkBusy(true);
        const result = await deleteApiKeysAction({ ids }).catch(() => null);
        setBulkBusy(false);
        if (!result) {
            setKeys(previous);
            return;
        }
        const gone = new Set(result.done);
        setKeys(previous.filter((row) => !gone.has(row.id)));
        selection.forget(result.done);
        if (result.error) setError(result.error);
        router.refresh();
    }

    function change<K extends keyof list.KeyFilters>(field: K, value: list.KeyFilters[K]) {
        setFilters((current) => ({ ...current, [field]: value }));
    }

    async function revoke(key: ApiKeyView) {
        await confirm({
            title: t("apiKeys.list.revokeTitle", { name: key.name }),
            description: t("apiKeys.list.revokeDescription"),
            confirmLabel: t("apiKeys.list.revoke"),
            pendingLabel: t("apiKeys.list.revoke"),
            danger: true,
            // A credential: its row dims until the server has answered.
            run: async () => {
                setLeavingId(key.id);
                const result = await revokeApiKeyAction(key.id);
                if (result.error) setError(result.error);
                else router.refresh();
                setLeavingId(null);
            }
        });
    }

    async function toggle(key: ApiKeyView, enabled: boolean) {
        const previous = keys;
        setKeys(keys.map((row) => (row.id === key.id ? { ...row, enabled } : row)));
        setError(null);
        let result: { error?: string };
        try {
            result = await toggleApiKeyAction({ id: key.id, enabled });
        } catch {
            result = { error: t("apiKeys.list.toggleFailed") };
        }
        if (result.error) {
            setKeys(previous);
            setError(result.error);
            return;
        }
        router.refresh();
    }

    async function remove(key: ApiKeyView) {
        await confirm({
            title: t("apiKeys.list.deleteTitle", { name: key.name }),
            description: t("apiKeys.list.deleteDescription"),
            confirmLabel: t("apiKeys.list.delete"),
            danger: true,
            // A credential: its row dims until the server has answered.
            run: async () => {
                setLeavingId(key.id);
                const result = await deleteApiKeyAction(key.id);
                if (result.error) setError(result.error);
                else router.refresh();
                setLeavingId(null);
            }
        });
    }

    return (
        <div className="flex flex-col gap-4">
            {error ? <p className={settingType.error}>{error}</p> : null}

            <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="flex min-w-0 flex-1 flex-wrap items-end gap-2">
                    <label className="flex min-w-[10rem] flex-1 flex-col gap-1">
                        <span className={settingType.hint}>
                            {t("apiKeys.list.search")}
                        </span>
                        <Input
                            value={filters.search}
                            placeholder={t("apiKeys.list.searchPlaceholder")}
                            autoComplete="off"
                            onChange={(event) => change("search", event.target.value)}
                        />
                    </label>
                    <label className="flex flex-col gap-1">
                        <span className={settingType.hint}>
                            {t("apiKeys.list.environment")}
                        </span>
                        <Select
                            value={filters.environment}
                            onValueChange={(value) => change("environment", value)}
                            className="w-40"
                            options={[
                                { value: "all", label: t("apiKeys.list.allEnvironments") },
                                ...API_KEY_ENVIRONMENTS.map((value) => ({
                                    value,
                                    label: environmentLabel(value, t)
                                }))
                            ]}
                        />
                    </label>
                    {/* Offered only where there is something to choose
                        between: an account with no app-minted keys does
                        not need a picker whose every option is "all". */}
                    {apps.length > 0 && (
                        <label className="flex flex-col gap-1">
                            <span className={settingType.hint}>
                                {t("apiKeys.list.app")}
                            </span>
                            <Select
                                value={filters.app}
                                onValueChange={(value) => change("app", value)}
                                className="w-40"
                                options={[
                                    { value: "all", label: t("apiKeys.list.allApps") },
                                    { value: "none", label: t("apiKeys.list.noApp") },
                                    ...apps.map((app) => ({
                                        value: app.id,
                                        label: app.name
                                    }))
                                ]}
                            />
                        </label>
                    )}
                    <label className="flex flex-col gap-1">
                        <span className={settingType.hint}>
                            {t("apiKeys.list.expiryLabel")}
                        </span>
                        <Select
                            value={filters.expiry}
                            onValueChange={(value) => change("expiry", value as list.ExpiryFilter)}
                            className="w-44"
                            options={list.EXPIRY_FILTERS.map((value) => ({
                                value,
                                label: expiryLabel(value, t)
                            }))}
                        />
                    </label>
                    <label className="flex flex-col gap-1">
                        <span className={settingType.hint}>
                            {t("apiKeys.list.sortBy")}
                        </span>
                        <Select
                            value={filters.sort}
                            onValueChange={(value) => change("sort", value as list.KeySort)}
                            className="w-44"
                            options={list.KEY_SORTS.map((value) => ({
                                value,
                                label: t(SORT_KEYS[value])
                            }))}
                        />
                    </label>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {keys.length > 0 ? (
                        <Button size="sm" variant="outline" asChild>
                            <Link href="/account/api-keys/usage" className="no-underline">
                                <BarChart3 className="size-4" />
                                {t("apiKeys.list.allUsage")}
                            </Link>
                        </Button>
                    ) : null}
                    <Button size="sm" variant="outline" asChild>
                        <Link href="/account/api-keys/reference" className="no-underline">
                            <BookOpen className="size-4" />
                            {t("apiKeys.list.reference")}
                        </Link>
                    </Button>
                    <Button size="sm" asChild>
                        <Link href="/account/api-keys/new" className="no-underline">
                            <Plus className="size-4" />
                            {t("apiKeys.list.newKey")}
                        </Link>
                    </Button>
                </div>
            </div>

            <p className={settingType.hint}>
                {keys.length === 0
                    ? t("apiKeys.list.none")
                    : narrowed
                      ? t("apiKeys.list.showing", { shown: shown.length, total: keys.length })
                      : t("apiKeys.list.count", { count: keys.length })}
            </p>

            {keys.length === 0 ? (
                <p className={cn(settingType.body, "text-muted-foreground")}>{t("apiKeys.list.emptyHint")}</p>
            ) : (
                // Scrolls sideways rather than shrinking: nine columns on a phone
                // would be nine unreadable ones. The same table every list in
                // Polaris is drawn as - servers, containers, game servers.
                <div className="flex flex-col gap-2">
                {selection.chosen.length > 0 ? (
                    <SelectionBar
                        count={selection.chosen.length}
                        label={t("apiKeys.list.selectionLabel")}
                        busy={bulkBusy}
                        onDelete={() => void removeChosen()}
                        onClear={selection.clear}
                    />
                ) : null}
                {/* Ctrl+A and Escape are heard here, as Drive's file list hears them. */}
                <div className="overflow-x-auto rounded-lg border border-border" onKeyDown={selection.onKeyDown}>
                    <table className={cn(settingType.body, "w-full min-w-[62rem]")}>
                        <thead className={cn(settingType.small, "bg-surface/60 text-start text-muted-foreground")}>
                            <tr>
                                <th scope="col" className="w-8 px-2 py-2">
                                    <Checkbox
                                        aria-label={t("apiKeys.list.selectAll")}
                                        checked={selection.all}
                                        indeterminate={selection.some}
                                        disabled={shownIds.length === 0}
                                        onChange={selection.toggleAll}
                                    />
                                </th>
                                <th scope="col" className="w-full max-w-0 px-3 py-2 font-medium">
                                    {t("apiKeys.list.columns.name")}
                                </th>
                                <th scope="col" className="px-3 py-2 font-medium">
                                    {t("apiKeys.list.columns.key")}
                                </th>
                                <th scope="col" className="px-3 py-2 font-medium">
                                    {t("apiKeys.list.environment")}
                                </th>
                                <th scope="col" className="px-3 py-2 font-medium">
                                    {t("apiKeys.list.app")}
                                </th>
                                <th scope="col" className="px-3 py-2 font-medium">
                                    {t("apiKeys.list.columns.expires")}
                                </th>
                                <th scope="col" className="px-3 py-2 font-medium">
                                    {t("apiKeys.list.columns.created")}
                                </th>
                                <th scope="col" className="px-3 py-2 font-medium">
                                    {t("apiKeys.list.columns.lastUsed")}
                                </th>
                                <th scope="col" className="px-3 py-2 text-end font-medium">
                                    {t("apiKeys.list.columns.callsToday")}
                                </th>
                                <th scope="col" className="px-3 py-2 font-medium">
                                    {t("apiKeys.list.columns.compromised")}
                                </th>
                                <th scope="col" className="px-3 py-2">
                                    <span className="sr-only">
                                        {t("apiKeys.list.columns.actions")}
                                    </span>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map((key) => (
                                <KeyRow
                                    key={key.id}
                                    entry={key}
                                    date={(iso) => format.date(iso)}
                                    leaving={leavingId === key.id}
                                    onRevoke={() => void revoke(key)}
                                    onToggle={(enabled) => void toggle(key, enabled)}
                                    onDelete={() => void remove(key)}
                                    chosen={selection.isChosen(key.id)}
                                    onChoose={(event) => selection.pressBox(key.id, event)}
                                />
                            ))}
                            {shown.length === 0 ? (
                                <tr>
                                    <td
                                        colSpan={11}
                                        className={cn(settingType.body, "px-3 py-10 text-center text-muted-foreground")}
                                    >
                                        <span className="flex flex-col items-center gap-2">
                                            {t("apiKeys.list.noMatch")}
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                onClick={() => setFilters(list.NO_FILTERS)}
                                            >
                                                {t("apiKeys.list.clearFilters")}
                                            </Button>
                                        </span>
                                    </td>
                                </tr>
                            ) : null}
                        </tbody>
                    </table>
                </div>
                </div>
            )}

            {confirmElement}
        </div>
    );
}

function KeyRow({
    entry,
    date,
    leaving,
    onRevoke,
    onToggle,
    onDelete,
    chosen,
    onChoose
}: {
    entry: ApiKeyView;
    date: (iso: string) => string;
    leaving: boolean;
    onRevoke: () => void;
    onToggle: (enabled: boolean) => void;
    onDelete: () => void;
    chosen: boolean;
    onChoose: (event: ReactMouseEvent) => void;
}) {
    const t = useTranslations("account");
    const href = `/account/api-keys/${entry.id}`;
    const state = list.lifecycleOf(entry);
    const soon = list.expiringSoon(entry);
    const limits = describeLimits(entry, t);

    return (
        <tr
            aria-selected={chosen}
            inert={leaving || undefined}
            className={cn(
                "border-t border-border hover:bg-card-hover",
                chosen && "bg-primary/5",
                leaving && removingRow
            )}
        >
            <td className="px-2 py-2 align-top">
                <Checkbox
                    aria-label={t("apiKeys.list.selectNamed", { name: entry.name })}
                    checked={chosen}
                    onClick={(event) => {
                        event.stopPropagation();
                        onChoose(event);
                    }}
                    onChange={() => undefined}
                />
            </td>
            <td className="max-w-0 px-3 py-2 align-top">
                <span className="flex min-w-0 items-center gap-2">
                    <Link
                        href={href}
                        className="min-w-0 truncate text-start font-medium no-underline hover:underline"
                        title={t("apiKeys.list.editNamed", { name: entry.name })}
                    >
                        {entry.name}
                    </Link>
                    {/* Only when it is not what a key normally is. A row that
                        says "Active" on every line says nothing on any of
                        them. */}
                    {state === "revoked" ? (
                        <Badge variant="danger">{t("apiKeys.list.revoked")}</Badge>
                    ) : state === "expired" ? (
                        <Badge variant="neutral">{t("apiKeys.list.expiry.expired")}</Badge>
                    ) : entry.enabled ? null : (
                        <Badge variant="warning" title={t("apiKeys.list.offHint")}>
                            {t("apiKeys.list.off")}
                        </Badge>
                    )}
                </span>
                {entry.description ? (
                    <p className={cn(settingType.small, "truncate")} title={entry.description}>
                        {entry.description}
                    </p>
                ) : null}
                <p className={cn(settingType.hint, "truncate")}>
                    {limits
                        ? t("apiKeys.list.scopesLimited", { count: entry.scopes.length, limits })
                        : t("apiKeys.list.scopes", { count: entry.scopes.length })}
                </p>
                {entry.lastUsedUserAgent ? (
                    <p
                        className={cn(settingType.hint, "truncate")}
                        title={entry.lastUsedUserAgent}
                    >
                        {entry.lastUsedIp
                            ? t("apiKeys.list.deviceFrom", {
                                  device: describeDevice(entry.lastUsedUserAgent),
                                  ip: entry.lastUsedIp
                              })
                            : describeDevice(entry.lastUsedUserAgent)}
                    </p>
                ) : null}
            </td>
            <td className="whitespace-nowrap px-3 py-2 align-top font-mono text-xs text-muted-foreground">
                {list.maskedKey(entry)}
            </td>
            <td className="whitespace-nowrap px-3 py-2 align-top">
                <Badge variant={entry.environment === "production" ? "primary" : "neutral"}>
                    {environmentLabel(entry.environment, t)}
                </Badge>
            </td>
            <td className="whitespace-nowrap px-3 py-2 align-top text-muted-foreground">
                {entry.projectName ?? t("apiKeys.list.noneApp")}
            </td>
            {/* The same tone as the two date columns beside it. A date that is
                merely a date has nothing to say, and reading brighter than
                "Created" made it look like it did; the color is kept for the
                two cases that do - it has run out, or it is about to. */}
            <td
                className={cn(
                    "whitespace-nowrap px-3 py-2 align-top",
                    state === "expired"
                        ? "text-danger"
                        : soon
                          ? "text-warning"
                          : "text-muted-foreground"
                )}
            >
                {entry.expiresAt ? (
                    <span title={date(entry.expiresAt)}>{date(entry.expiresAt)}</span>
                ) : (
                    t("apiKeys.list.never")
                )}
            </td>
            <td className="whitespace-nowrap px-3 py-2 align-top text-muted-foreground">
                {date(entry.createdAt)}
            </td>
            <td className="whitespace-nowrap px-3 py-2 align-top text-muted-foreground">
                {entry.lastUsedAt ? (
                    <RelativeTime iso={entry.lastUsedAt} />
                ) : (
                    t("apiKeys.list.never")
                )}
            </td>
            <td
                className="whitespace-nowrap px-3 py-2 text-end align-top tabular-nums"
                title={t("apiKeys.list.callsRecently", { count: entry.usedRecently })}
            >
                {entry.usedToday === 0 ? (
                    <span className="text-muted-foreground">0</span>
                ) : (
                    entry.usedToday
                )}
            </td>
            <td className={cn(settingType.hint, "whitespace-nowrap px-3 py-2 align-top")}>
                {t("apiKeys.list.comingSoon")}
            </td>
            <td className="px-3 py-2 align-top">
                <span className="flex items-center justify-end gap-0.5">
                    {/* Gone for a revoked key: that one is over, and a switch
                        would promise it could come back. */}
                    {state === "revoked" ? null : (
                        <span className="me-1 inline-flex" title={t("apiKeys.list.offHint")}>
                            <Switch
                                checked={entry.enabled}
                                onChange={onToggle}
                                aria-label={t("apiKeys.list.toggleNamed", { name: entry.name })}
                            />
                        </span>
                    )}
                    <Button size="icon" variant="ghost" asChild>
                        <Link
                            href={`${href}/usage`}
                            className="no-underline"
                            aria-label={t("apiKeys.usage.title", { name: entry.name })}
                            title={t("apiKeys.list.usage")}
                        >
                            <BarChart3 className="size-4" />
                        </Link>
                    </Button>
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                size="icon"
                                variant="ghost"
                                aria-label={t("apiKeys.list.menuFor", { name: entry.name })}
                                title={t("apiKeys.list.more")}
                            >
                                <MoreHorizontal className="size-4" />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-44">
                            <DropdownMenuItem asChild>
                                <Link href={href} className="no-underline">
                                    <Pencil className="size-3.5" />
                                    {t("apiKeys.list.edit")}
                                </Link>
                            </DropdownMenuItem>
                            {state === "revoked" ? null : (
                                <DropdownMenuItem variant="danger" onSelect={onRevoke}>
                                    <Ban className="size-3.5" />
                                    {t("apiKeys.list.revoke")}
                                </DropdownMenuItem>
                            )}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={onDelete} variant="danger">
                                <Trash2 className="size-3.5" />
                                {t("apiKeys.list.delete")}
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </span>
            </td>
        </tr>
    );
}
