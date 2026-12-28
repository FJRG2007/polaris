"use client";

/**
 * Limiting a person, a group or a policy to some of an app's things, with what
 * they may do on each. One block per app that can be limited.
 */

import { Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { PolarisAppIcon } from "@/components/polaris-app-icon";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    SCOPABLE_APPS,
    scopeFeatures,
    type ScopableApp,
    type ScopePrincipalType
} from "@polaris/core";
import { Button, Checkbox, Input, SegmentedControl, Skeleton, cn, settingType } from "@polaris/ui";
import {
    loadLimitsAction,
    saveLimitAction,
    searchLimitResourcesAction,
    type AppLimit
} from "@/app/(app)/admin/access-limits/actions";

/** The label of one feature of one app: only the pairs SCOPABLE_APPS defines. */
type FeatureKey = {
    [A in ScopableApp]: `accessLimits.features.${A}.${(typeof SCOPABLE_APPS)[A]["features"][number]}`;
}[ScopableApp];

function featureKey(app: ScopableApp, feature: string): FeatureKey {
    return `accessLimits.features.${app}.${feature}` as FeatureKey;
}

interface Principal {
    readonly type: ScopePrincipalType;
    readonly id: string;
}

export function AccessLimits({ type, id }: Principal) {
    const t = useTranslations("admin");
    const [limits, setLimits] = useState<AppLimit[] | null>(null);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(async () => {
        try {
            const result = await loadLimitsAction({ type, id });
            setLimits(result.limits ?? []);
            setError(result.error ?? null);
        } catch {
            setLimits([]);
            setError(t("accessLimits.failed"));
        }
    }, [type, id, t]);

    useEffect(() => {
        void load();
    }, [load]);

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div>
                <h2 className="text-sm font-medium">{t("accessLimits.title")}</h2>
                <p className={cn(settingType.body, "mt-1 text-muted-foreground")}>
                    {t("accessLimits.hint")}
                </p>
            </div>
            {error && (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            )}
            {limits === null ? (
                <Skeleton className="h-10 w-full" />
            ) : (
                limits.map((limit) => (
                    <AppLimitBlock
                        key={limit.app}
                        principal={{ type, id }}
                        limit={limit}
                        onSaved={load}
                    />
                ))
            )}
        </div>
    );
}

type Entries = NonNullable<AppLimit["entries"]>;

function AppLimitBlock({
    principal,
    limit,
    onSaved
}: {
    principal: Principal;
    limit: AppLimit;
    onSaved: () => Promise<void>;
}) {
    const t = useTranslations("admin");
    const [entries, setEntries] = useState<Entries | null>(limit.entries);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const app: ScopableApp = limit.app;
    const name = t(`accessLimits.apps.${app}`);
    const dirty = JSON.stringify(entries) !== JSON.stringify(limit.entries);

    // What was saved replaces the draft when a reload brings new entries. Done
    // while rendering rather than in an effect: an effect also ran right after
    // the first draw, and a choice made in that moment ("Only chosen") was put
    // back to what was saved.
    const [shown, setShown] = useState(limit.entries);
    if (shown !== limit.entries) {
        setShown(limit.entries);
        setEntries(limit.entries);
    }

    async function save() {
        setBusy(true);
        setError(null);
        try {
            const result = await saveLimitAction({
                principal,
                app,
                entries:
                    entries?.map((entry) => ({ id: entry.id, features: entry.features })) ?? null
            });
            if (result.error) setError(result.error);
            else await onSaved();
        } catch {
            setError(t("accessLimits.failed"));
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <PolarisAppIcon appId={app} size={18} />
                <span className="min-w-0 flex-1 truncate text-sm font-medium" title={name}>
                    {name}
                </span>
                <SegmentedControl
                    size="sm"
                    value={entries === null ? "all" : "some"}
                    aria-label={t("accessLimits.modeLabel", { app: name })}
                    onValueChange={(next) =>
                        setEntries(next === "all" ? null : (limit.entries ?? []))
                    }
                    options={[
                        { value: "all", label: t("accessLimits.all"), disabled: busy },
                        { value: "some", label: t("accessLimits.some"), disabled: busy }
                    ]}
                />
            </div>

            {entries !== null && (
                <>
                    {entries.length === 0 ? (
                        <p className={cn(settingType.hint)}>{t("accessLimits.none")}</p>
                    ) : (
                        <ul className="flex max-h-72 flex-col divide-y divide-border overflow-y-auto overscroll-contain rounded-md border border-border">
                            {entries.map((entry) => {
                                const label = entry.label ?? t("accessLimits.gone");
                                return (
                                    <li
                                        key={entry.id}
                                        className="flex min-w-0 flex-col gap-1.5 px-3 py-2"
                                    >
                                        <div className="flex min-w-0 items-center gap-2">
                                            <span
                                                className="min-w-0 flex-1 truncate text-sm"
                                                title={label}
                                            >
                                                {label}
                                            </span>
                                            <Button
                                                size="icon"
                                                variant="ghost"
                                                disabled={busy}
                                                aria-label={t("accessLimits.remove", {
                                                    name: label
                                                })}
                                                onClick={() =>
                                                    setEntries(
                                                        entries.filter((one) => one.id !== entry.id)
                                                    )
                                                }
                                            >
                                                <Trash2 className="size-4" aria-hidden />
                                            </Button>
                                        </div>
                                        <div className="flex flex-wrap gap-x-4 gap-y-1">
                                            {SCOPABLE_APPS[app].features.map((feature) => {
                                                const others = entry.features.filter(
                                                    (one) => one !== feature
                                                );
                                                const implied = scopeFeatures(app, others).includes(
                                                    feature
                                                );
                                                return (
                                                    <label
                                                        key={feature}
                                                        className="flex items-center gap-1.5 text-sm"
                                                    >
                                                        <Checkbox
                                                            checked={
                                                                implied ||
                                                                entry.features.includes(feature)
                                                            }
                                                            disabled={busy || implied}
                                                            onChange={(event) => {
                                                                const features = event.target
                                                                    .checked
                                                                    ? [...others, feature]
                                                                    : others;
                                                                setEntries(
                                                                    entries.map((one) =>
                                                                        one.id === entry.id
                                                                            ? { ...one, features }
                                                                            : one
                                                                    )
                                                                );
                                                            }}
                                                        />
                                                        {t(featureKey(app, feature))}
                                                    </label>
                                                );
                                            })}
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                    <ResourceSearch
                        app={app}
                        taken={new Set(entries.map((entry) => entry.id))}
                        onPick={(resource) =>
                            setEntries([...entries, { ...resource, features: ["view"] }])
                        }
                    />
                </>
            )}

            {error && (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            )}
            {dirty && (
                <div className="flex flex-wrap justify-end gap-2">
                    <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setEntries(limit.entries)}
                    >
                        {t("accessLimits.discard")}
                    </Button>
                    <Button size="sm" disabled={busy} onClick={() => void save()}>
                        {t("accessLimits.save")}
                    </Button>
                </div>
            )}
        </div>
    );
}

function ResourceSearch({
    app,
    taken,
    onPick
}: {
    app: ScopableApp;
    taken: ReadonlySet<string>;
    onPick: (resource: { id: string; label: string }) => void;
}) {
    const t = useTranslations("admin");
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState(false);
    const [found, setFound] = useState<{ id: string; label: string }[] | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        if (!open) return;
        let stale = false;
        const timer = setTimeout(() => {
            searchLimitResourcesAction(app, query)
                .then((result) => {
                    if (stale) return;
                    setFound(result);
                    setFailed(false);
                })
                .catch(() => !stale && setFailed(true));
        }, 200);
        return () => {
            stale = true;
            clearTimeout(timer);
        };
    }, [app, query, open]);

    const offered = found?.filter((resource) => !taken.has(resource.id));

    return (
        <div
            className="flex min-w-0 flex-col gap-1"
            // Kept open while several are being picked: it closes only when
            // focus leaves the field and its list, or on Escape.
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
            }}
            onKeyDown={(event) => {
                if (event.key !== "Escape" || !open) return;
                event.preventDefault();
                event.stopPropagation();
                setOpen(false);
            }}
        >
            <Input
                type="search"
                value={query}
                placeholder={t(`accessLimits.search.${app}`)}
                aria-label={t(`accessLimits.search.${app}`)}
                onFocus={() => setOpen(true)}
                onChange={(event) => {
                    setOpen(true);
                    setQuery(event.target.value);
                }}
            />
            {open && (
                <div className="flex max-h-48 flex-col overflow-y-auto overscroll-contain rounded-md border border-border">
                    {failed ? (
                        <p role="alert" className={cn(settingType.error, "px-3 py-2")}>
                            {t("accessLimits.failed")}
                        </p>
                    ) : offered === undefined ? (
                        <Skeleton className="h-8 w-full" />
                    ) : offered.length === 0 ? (
                        <p className={cn(settingType.hint, "px-3 py-2")}>
                            {t("accessLimits.noMatch")}
                        </p>
                    ) : (
                        offered.map((resource) => (
                            <button
                                key={resource.id}
                                type="button"
                                title={resource.label}
                                className="truncate px-3 py-1.5 text-start text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                // A click must not blur the field: Safari does not focus buttons.
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => onPick(resource)}
                            >
                                {resource.label}
                            </button>
                        ))
                    )}
                </div>
            )}
        </div>
    );
}
