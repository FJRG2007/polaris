"use client";

/**
 * The pieces of Deploy's new-service dialog that other screens reuse: the
 * template form (the marketplace opens it on one template) and the server
 * picker every source shares. Kept apart from the project view so a screen that
 * only needs the form does not pull in the whole canvas.
 */

import { OwnTemplates } from "./own-templates";
import type { StackSource } from "@/lib/deploy/stack-source";
import { ServerPicker } from "@/components/server-picker";
import * as deployActions from "./actions";
import { LoginOnCreate, type LoginOnCreateValue } from "./service-login";
import { ChevronRight, Loader2 } from "lucide-react";
import type { NamespaceKey } from "@/lib/i18n/types";
import { Button, Input } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useMemo, useState, useTransition } from "react";
import {
    dbEngineLabel,
    SERVICE_TEMPLATES,
    serviceTemplate,
    type ServiceTemplate
} from "@polaris/core";
import { Field } from "./form-field";

/** Where the servers a new service can deploy to are read from. */
export interface DeployServers {
    readonly environmentId?: string;
}

/**
 * The server a new service deploys to: the machine Polaris runs on unless
 * another is picked. The servers themselves are read by the picker a page at a
 * time, scoped to the environment being deployed into - the project owner's
 * machines rather than those of whoever happens to be filling the form in.
 */
export function useDeployServers(environmentId?: string): {
    servers: DeployServers;
    serverId: string;
    setServerId: (id: string) => void;
} {
    const [serverId, setServerId] = useState("local");
    const servers = useMemo(() => ({ environmentId }), [environmentId]);
    return { servers, serverId, setServerId };
}

export function ServerField({
    servers,
    value,
    onChange
}: {
    servers: DeployServers;
    value: string;
    onChange: (id: string) => void;
}) {
    const t = useTranslations("deploy");
    return (
        <Field label={t("view.server")} hint={t("view.serverHint")}>
            <ServerPicker
                value={value}
                onValueChange={(id) => onChange(id)}
                environmentId={servers.environmentId}
                includeLocal
                aria-label={t("view.server")}
            />
        </Field>
    );
}

/** What a template creates besides its own service, in the picker's words. */
function templateExtra(
    template: ServiceTemplate
): { engine: string } | { companion: string } | null {
    if (template.database) return { engine: dbEngineLabel(template.database.engine) };
    if (template.companion) return { companion: template.companion.label };
    return null;
}

/** A one-click service: pick a template, name it, and it deploys with its
 *  volumes and variables already set. */
export function NewTemplateForm({
    environmentId,
    initialTemplateId,
    onOwn,
    onDone
}: {
    environmentId: string;
    /** Opens on this template rather than the list: the marketplace picked it. */
    initialTemplateId?: string;
    /** One somebody saved was picked. Absent leaves the saved ones out. */
    onOwn?: (source: StackSource) => void;
    onDone: () => void;
}) {
    const t = useTranslations("deploy");
    const initial = initialTemplateId ? serviceTemplate(initialTemplateId) : null;
    const [picked, setPicked] = useState<ServiceTemplate | null>(initial);
    const [name, setName] = useState(initial?.name ?? "");
    const [query, setQuery] = useState("");
    const { servers, serverId, setServerId } = useDeployServers(environmentId);
    const [error, setError] = useState<string | null>(null);
    const [login, setLogin] = useState<LoginOnCreateValue>(null);
    const [pending, startTransition] = useTransition();

    function submit() {
        if (!picked) return;
        setError(null);
        startTransition(async () => {
            const result = await deployActions.createApplicationAction({
                login: login ?? undefined,
                environmentId,
                name: name.trim() || picked.name,
                templateId: picked.id,
                serverId
            });
            if (result.error) setError(result.error);
            else onDone();
        });
    }

    const describe = (template: ServiceTemplate) =>
        t(`view.template.catalog.${template.id}.description` as NamespaceKey<"deploy">);
    const firstRun = (template: ServiceTemplate) =>
        t(`view.template.catalog.${template.id}.firstRun` as NamespaceKey<"deploy">);

    if (!picked) {
        const needle = query.trim().toLowerCase();
        const shown = [...SERVICE_TEMPLATES]
            .sort((a, b) => a.name.localeCompare(b.name))
            .filter(
                (template) =>
                    !needle ||
                    template.name.toLowerCase().includes(needle) ||
                    describe(template).toLowerCase().includes(needle)
            );
        return (
            <div className="flex flex-col gap-2">
                <Input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t("view.template.search")}
                    aria-label={t("view.template.search")}
                    autoFocus
                />
                <div className="flex max-h-96 flex-col gap-1 overflow-y-auto overscroll-contain">
                    {onOwn && (
                        <OwnTemplates
                            environmentId={environmentId}
                            needle={needle}
                            onOpen={onOwn}
                        />
                    )}
                    {shown.length === 0 && (
                        <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                            {t("view.template.none")}
                        </p>
                    )}
                    {shown.map((template) => (
                        <button
                            key={template.id}
                            type="button"
                            onClick={() => {
                                setPicked(template);
                                setName(template.name);
                            }}
                            className="group flex items-center gap-3 rounded-lg px-3 py-2.5 text-start transition-colors hover:bg-muted"
                        >
                            <span className="min-w-0 flex-1">
                                <span className="block text-sm font-medium text-foreground">
                                    {template.name}
                                    {(() => {
                                        const extra = templateExtra(template);
                                        if (!extra) return null;
                                        return (
                                            <span className="ms-1.5 text-xs font-normal text-muted-foreground">
                                                {"engine" in extra
                                                    ? t("view.template.withEngine", {
                                                          engine: extra.engine
                                                      })
                                                    : t("view.template.withCompanion", {
                                                          companion: extra.companion
                                                      })}
                                            </span>
                                        );
                                    })()}
                                </span>
                                <span
                                    className="block truncate text-xs text-muted-foreground"
                                    title={describe(template)}
                                >
                                    {describe(template)}
                                </span>
                            </span>
                            <ChevronRight className="size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                        </button>
                    ))}
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
                {picked.description} <span className="font-mono text-xs">{picked.image}</span>
            </p>
            <Field label={t("view.name")}>
                <Input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={picked.name}
                />
            </Field>
            <ServerField servers={servers} value={serverId} onChange={setServerId} />
            {picked.database && (
                <p className="text-xs text-muted-foreground">
                    {t("view.template.createsDatabase", {
                        engine: dbEngineLabel(picked.database.engine)
                    })}
                </p>
            )}
            {picked.companion && (
                <p className="text-xs text-muted-foreground">
                    {t("view.template.createsCompanion", { companion: picked.companion.label })}
                </p>
            )}
            <p className="text-xs text-muted-foreground">
                {firstRun(picked)}
                {picked.secrets.length > 0 && t("view.template.secrets")}
                {picked.prepare?.length ? t("view.template.setup") : ""}
            </p>
            <LoginOnCreate environmentId={environmentId} value={login} onChange={setLogin} />
            {error && <p className="text-sm text-danger">{error}</p>}
            <div className="flex flex-wrap justify-end gap-2">
                {!initial && (
                    <Button
                        variant="ghost"
                        className="me-auto"
                        onClick={() => setPicked(null)}
                        disabled={pending}
                    >
                        {t("view.template.other")}
                    </Button>
                )}
                <Button onClick={submit} disabled={pending}>
                    {pending && <Loader2 className="size-4 animate-spin" />} {t("view.deploy")}
                </Button>
            </div>
        </div>
    );
}
