"use client";

/** What one group may use. */

import { useMemo, useState } from "react";
import { INTELLIGENCE_LEVELS } from "@/lib/polar/shared";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { FEATURES, UNRESTRICTED, type Policy } from "@/lib/polar/company/rules";
import type { AccessPage, GroupView, ProviderChoice } from "@/lib/polar/company/shared";
import {
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Textarea
} from "@polaris/ui";

type Chosen = Map<string, string[] | null>;
/** Most models of one provider drawn at once; the search narrows the rest. */
const MODELS_SHOWN = 30;

export function PolicyDialog({
    group,
    name,
    page,
    onSave,
    onClose
}: {
    group: GroupView;
    name: string;
    page: AccessPage;
    onSave: (policy: Policy | null) => Promise<boolean>;
    onClose: () => void;
}) {
    const t = useTranslations("polar");
    const start = group.policy ?? UNRESTRICTED;
    const [chosen, setChosen] = useState<Chosen | null>(
        start.providers ? new Map(start.providers.map((rule) => [rule.provider, rule.models])) : null
    );
    const [features, setFeatures] = useState(start.features);
    const [agents, setAgents] = useState(start.agents);
    const [maxEffort, setMaxEffort] = useState(start.maxEffort);
    const [sites, setSites] = useState((start.blockedSites ?? []).join("\n"));
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState<string | null>(null);
    const [typed, setTyped] = useState("");
    const [busy, setBusy] = useState(false);

    // A provider the rule names is listed even when nothing reaches it today.
    const providers = useMemo<ProviderChoice[]>(() => {
        const known = new Set(page.providers.map((entry) => entry.slug));
        const missing = (start.providers ?? []).filter((rule) => !known.has(rule.provider));
        return [...page.providers, ...missing.map((rule) => ({ slug: rule.provider, name: rule.provider, models: [] }))];
    }, [page.providers, start.providers]);

    const needle = query.trim().toLowerCase();
    const matches = (provider: ProviderChoice) =>
        !needle ||
        provider.name.toLowerCase().includes(needle) ||
        provider.models.some((model) => `${model.name} ${model.id}`.toLowerCase().includes(needle));

    const set = (slug: string, models: string[] | null | undefined) => {
        const next = new Map(chosen ?? []);
        if (models === undefined || (models !== null && models.length === 0)) next.delete(slug);
        else next.set(slug, models);
        setChosen(next);
    };
    const toggleModel = (provider: ProviderChoice, id: string, on: boolean) => {
        const held = chosen?.get(provider.slug);
        const list = held === null ? provider.models.map((model) => model.id) : (held ?? []);
        set(provider.slug, on ? [...new Set([...list, id])] : list.filter((entry) => entry !== id));
    };

    const save = async (policy: Policy | null) => {
        setBusy(true);
        await onSave(policy);
        setBusy(false);
    };
    // One per line; a pasted address keeps only its host.
    const blockedSites = [
        ...new Set(
            sites
                .split(/[\s,]+/)
                .map((entry) =>
                    entry.replace(/^[a-z]+:\/\//i, "").replace(/[/?#].*$/, "").toLowerCase()
                )
                .filter(Boolean)
                .map((entry) => entry.slice(0, 260))
        )
    ].slice(0, 500);
    const draft: Policy = {
        providers: chosen ? [...chosen].map(([provider, models]) => ({ provider, models })) : null,
        features,
        agents,
        maxEffort,
        ...(blockedSites.length > 0 ? { blockedSites } : {})
    };

    return (
        <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
            <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate" title={name}>
                        {name}
                    </DialogTitle>
                    <DialogDescription>{t("access.dialogHint")}</DialogDescription>
                </DialogHeader>
                <div className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain pe-1">
                    <section className="flex flex-col gap-2">
                        <Label>{t("access.models")}</Label>
                        <Select
                            value={chosen ? "only" : "all"}
                            onValueChange={(value) => setChosen(value === "only" ? new Map() : null)}
                            aria-label={t("access.models")}
                            options={[
                                { value: "all", label: t("access.allModels") },
                                { value: "only", label: t("access.onlyThese") }
                            ]}
                        />
                        {chosen ? (
                            <>
                                <Input
                                    value={query}
                                    placeholder={t("access.search")}
                                    aria-label={t("access.search")}
                                    onChange={(event) => setQuery(event.target.value)}
                                />
                                {providers.length === 0 ? (
                                    <p className="text-xs text-muted-foreground">{t("access.noProviders")}</p>
                                ) : null}
                                <ul className="divide-y divide-border rounded-md border border-border">
                                    {providers.filter(matches).map((provider) => {
                                        const held = chosen.get(provider.slug);
                                        const expanded = open === provider.slug || (!!needle && providers.length < 4);
                                        const shown = provider.models.filter(
                                            (model) =>
                                                !needle ||
                                                provider.name.toLowerCase().includes(needle) ||
                                                `${model.name} ${model.id}`.toLowerCase().includes(needle)
                                        );
                                        const extra = (held ?? []).filter(
                                            (id) => !provider.models.some((model) => model.id === id)
                                        );
                                        return (
                                            <li key={provider.slug} className="px-2 py-1.5">
                                                <div className="flex items-center gap-2">
                                                    <Checkbox
                                                        checked={held === null}
                                                        onChange={(event) => set(provider.slug, event.target.checked ? null : undefined)}
                                                        aria-label={t("access.allOf", { name: provider.name })}
                                                    />
                                                    <span className="min-w-0 flex-1 truncate text-sm" title={provider.name}>
                                                        {provider.name}
                                                    </span>
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        className="shrink-0"
                                                        aria-expanded={expanded}
                                                        onClick={() => setOpen(expanded ? null : provider.slug)}
                                                    >
                                                        {held === null
                                                            ? t("access.all")
                                                            : t("access.chosen", { count: held?.length ?? 0 })}
                                                    </Button>
                                                </div>
                                                {expanded ? (
                                                    <div className="mt-1 flex flex-col gap-1 ps-6">
                                                        {[...extra.map((id) => ({ id, name: id })), ...shown]
                                                            .slice(0, MODELS_SHOWN)
                                                            .map((model) => (
                                                                <Option
                                                                    key={model.id}
                                                                    label={model.name}
                                                                    checked={held === null || !!held?.includes(model.id)}
                                                                    onChange={(on) => toggleModel(provider, model.id, on)}
                                                                />
                                                            ))}
                                                        {shown.length > MODELS_SHOWN ? (
                                                            <p className="text-xs text-muted-foreground">
                                                                {t("access.searchMore")}
                                                            </p>
                                                        ) : null}
                                                        <form
                                                            className="flex gap-2"
                                                            onSubmit={(event) => {
                                                                event.preventDefault();
                                                                const id = typed.trim();
                                                                if (id) toggleModel(provider, id, true);
                                                                setTyped("");
                                                            }}
                                                        >
                                                            <Input
                                                                value={typed}
                                                                placeholder={t("access.modelId")}
                                                                aria-label={t("access.modelId")}
                                                                className="min-w-0 flex-1"
                                                                onChange={(event) => setTyped(event.target.value)}
                                                            />
                                                            <Button type="submit" variant="outline" size="sm">
                                                                {t("access.add")}
                                                            </Button>
                                                        </form>
                                                    </div>
                                                ) : null}
                                            </li>
                                        );
                                    })}
                                </ul>
                                <p className="text-xs text-muted-foreground">{t("access.ownEndpoint")}</p>
                            </>
                        ) : null}
                    </section>

                    <section className="flex flex-col gap-2">
                        <Label>{t("access.featuresTitle")}</Label>
                        <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                            {FEATURES.map((feature) => (
                                <Option
                                    key={feature}
                                    label={t(`access.features.${feature}`)}
                                    checked={features === null || features.includes(feature)}
                                    onChange={(on) => {
                                        const list = features ?? [...FEATURES];
                                        const next = on ? [...new Set([...list, feature])] : list.filter((f) => f !== feature);
                                        setFeatures(next.length === FEATURES.length ? null : next);
                                    }}
                                />
                            ))}
                        </div>
                    </section>

                    <section className="flex flex-col gap-2">
                        <Label>{t("access.agentsTitle")}</Label>
                        <Select
                            value={agents ? "only" : "all"}
                            onValueChange={(value) => setAgents(value === "only" ? [] : null)}
                            aria-label={t("access.agentsTitle")}
                            options={[
                                { value: "all", label: t("access.sharedAgents") },
                                { value: "only", label: t("access.onlyThese") }
                            ]}
                        />
                        {agents && page.agents.length === 0 ? (
                            <p className="text-xs text-muted-foreground">{t("access.noAgents")}</p>
                        ) : null}
                        {agents
                            ? page.agents.map((agent) => (
                                  <Option
                                      key={agent.id}
                                      label={agent.name}
                                      checked={agents.includes(agent.id)}
                                      onChange={(on) =>
                                          setAgents(on ? [...agents, agent.id] : agents.filter((id) => id !== agent.id))
                                      }
                                  />
                              ))
                            : null}
                    </section>

                    <section className="flex flex-col gap-2">
                        <Label id="blocked-sites-label">{t("access.blockedSites")}</Label>
                        <Textarea
                            aria-labelledby="blocked-sites-label"
                            rows={3}
                            value={sites}
                            placeholder="example.com"
                            onChange={(event) => setSites(event.target.value)}
                        />
                        <p className="text-xs text-muted-foreground">{t("access.blockedSitesHint")}</p>
                    </section>

                    <details>
                        <summary className="cursor-pointer text-sm text-muted-foreground">{t("access.advanced")}</summary>
                        <div className="mt-2 flex flex-col gap-2">
                            <Label>{t("access.maxEffort")}</Label>
                            <Select
                                value={maxEffort ?? "none"}
                                onValueChange={(value) =>
                                    setMaxEffort(INTELLIGENCE_LEVELS.find((level) => level === value) ?? null)
                                }
                                aria-label={t("access.maxEffort")}
                                options={[
                                    { value: "none", label: t("access.noCap") },
                                    ...INTELLIGENCE_LEVELS.map((level) => ({
                                        value: level,
                                        label: t(`access.effort.${level}`)
                                    }))
                                ]}
                            />
                        </div>
                    </details>
                </div>
                <DialogFooter className="flex-wrap gap-2">
                    {group.policy ? (
                        <Button variant="ghost" disabled={busy} onClick={() => void save(null)}>
                            {t("access.removeRule")}
                        </Button>
                    ) : null}
                    <Button variant="outline" disabled={busy} onClick={onClose}>
                        {t("access.cancel")}
                    </Button>
                    <Button disabled={busy || chosen?.size === 0} onClick={() => void save(draft)}>
                        {t("access.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function Label({ id, children }: { id?: string; children: string }) {
    return <h4 id={id} className="text-sm font-medium text-foreground">{children}</h4>;
}

function Option({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
    return (
        <label className="flex min-w-0 cursor-pointer items-center gap-2 text-sm">
            <Checkbox checked={checked} onChange={(event) => onChange(event.target.checked)} />
            <span className="min-w-0 truncate" title={label}>
                {label}
            </span>
        </label>
    );
}
