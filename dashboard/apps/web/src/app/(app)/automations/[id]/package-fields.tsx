"use client";

/**
 * The settings of a package step: which action it runs (searched on the
 * server, a page at a time), the connection holding the service's credential,
 * and the action's own fields, drawn from its manifest and checked by the same
 * schema the engine checks them with.
 *
 * Picking an action pins the version it has now; a saved step keeps running
 * that version whatever the package ships later.
 */

import Link from "next/link";
import * as core from "@polaris/core";
import { AppStepFields } from "./app-step-fields";
import { packageActionsAction } from "../actions";
import { PagedPicker } from "@/components/paged-picker";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

type Config = Record<string, any>;

const views = new Map<string, core.PackageActionView>();

/** What a package step is called under its name, once this browser has read its action. */
export function packageStepLabel(config: unknown): string | null {
    const value = (config ?? {}) as Config;
    if (typeof value.package !== "string" || !value.package || typeof value.action !== "string") return null;
    const ref = core.packageActionRef(value.package, value.action, Number(value.version) || 1);
    return views.get(ref)?.name ?? `${value.package}: ${value.action}`;
}

function refOf(config: Config): string | null {
    return typeof config.package === "string" && config.package && typeof config.action === "string" && config.action
        ? core.packageActionRef(config.package, config.action, Number(config.version) || 1)
        : null;
}

export function PackageFields({
    config,
    setConfig,
    disabled,
    connection
}: {
    config: Config;
    setConfig: (config: unknown) => void;
    disabled: boolean;
    /** The connection picker, over the automation secrets of the kinds the package takes. */
    connection: (kinds: readonly string[], value: string, onPick: (id: string) => void) => ReactNode;
}) {
    const t = useTranslations("automations");
    const ref = refOf(config);
    const [view, setView] = useState<core.PackageActionView | null>(() => (ref ? (views.get(ref) ?? null) : null));
    const [missing, setMissing] = useState(false);

    useEffect(() => {
        if (!ref || views.has(ref)) {
            setView(ref ? (views.get(ref) ?? null) : null);
            setMissing(false);
            return;
        }
        let live = true;
        void packageActionsAction({ ids: [ref] }).then((page) => {
            if (!live || "error" in page) return;
            const found = page.items[0] ?? null;
            if (found) views.set(found.id, found);
            setView(found);
            setMissing(found === null);
        });
        return () => {
            live = false;
        };
    }, [ref]);

    const pick = (id: string, item: core.PackageActionView | null) => {
        const parsed = core.parsePackageActionRef(id);
        if (!parsed) return;
        if (item) {
            views.set(item.id, item);
            setView(item);
        }
        setConfig({
            package: parsed.package,
            action: parsed.action,
            version: parsed.version,
            // A connection is the package's; another package's would never fit.
            connectionId: parsed.package === config.package ? (config.connectionId ?? "") : "",
            input: {}
        });
    };

    return (
        <div className="space-y-3">
            <label className="block min-w-0 space-y-1 text-sm">
                <span>{`${t("packages.action")} *`}</span>
                <PagedPicker<core.PackageActionView>
                    read={packageActionsAction}
                    scope={{}}
                    cache="automation-package-actions"
                    value={ref}
                    selectedLabel={view?.name}
                    itemDetail={(item) => item.description || null}
                    placeholder={t("packages.actionPick")}
                    searchPlaceholder={t("packages.actionSearch")}
                    emptyText={t("packages.actionNone")}
                    disabled={disabled}
                    onValueChange={pick}
                    aria-label={t("packages.action")}
                />
            </label>
            {missing ? (
                <p role="alert" className="text-xs text-danger">
                    {t("packages.versionGone")}
                </p>
            ) : null}
            {view ? (
                <>
                    <p className="text-xs text-muted-foreground">
                        {t("packages.version", { version: view.version })}
                        {view.deprecated ? ` ${t("packages.deprecated")}` : ""}
                    </p>
                    {view.connectionKinds.length > 0 ? (
                        <div className="min-w-0 space-y-1 text-sm">
                            <span>{`${t("packages.connection", { name: view.packageName })} *`}</span>
                            {connection(view.connectionKinds, config.connectionId ?? "", (connectionId) =>
                                setConfig({ ...config, connectionId })
                            )}
                            <p className="text-xs text-muted-foreground">
                                {view.auth === "basic" ? t("packages.connectionBasic") : t("packages.connectionToken")}{" "}
                                {view.credentialHelp ? (
                                    <a className="underline" href={view.credentialHelp} target="_blank" rel="noreferrer noopener">
                                        {t("packages.credentialHelp", { name: view.packageName })}
                                    </a>
                                ) : null}{" "}
                                <Link className="underline" href="/automations/secrets">
                                    {t("secrets.title")}
                                </Link>
                            </p>
                        </div>
                    ) : null}
                    <AppStepFields
                        step={{
                            type: "core.package",
                            app: view.package,
                            appName: view.packageName,
                            label: view.name,
                            description: view.description,
                            fields: view.fields,
                            output: view.output
                        }}
                        config={config.input ?? {}}
                        setConfig={(input) => setConfig({ ...config, input })}
                        disabled={disabled}
                    />
                </>
            ) : null}
        </div>
    );
}
