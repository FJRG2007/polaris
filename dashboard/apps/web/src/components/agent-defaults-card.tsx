"use client";

/**
 * One tier of Agents defaults, wherever it is being edited.
 *
 * The same card serves a person's own tiers under Apps > Agents and the
 * deployment-wide one under Admin, because they answer identical questions and
 * differ only in who they apply to and who may save them. Which of those it is
 * arrives as props: the label, what an inherited value falls through to, and the
 * action that stores it.
 *
 * The model comes first, with what it resolves to and whose key pays for it.
 * Every field offers its default beside its values, naming what that currently
 * resolves to, and a field decided here is marked. Enigma and the review's
 * wording stay folded until something in them is changed.
 */

import * as core from "@polaris/core";
import { Trash2 } from "lucide-react";
import { runAction } from "@/lib/run-action";
import { useState, useTransition } from "react";
import { Badge, Button, Card, CardBody, Input, isDirty, Select } from "@polaris/ui";
import { ModelFallbackList } from "@/components/model-fallback-list";
import { ReviewFields } from "@/components/agents/review-fields";
import { ReviewOutputFields } from "@/components/agents/review-output-fields";
import { ModelPicker, type PickerModel } from "@/components/model-picker";
import type { AgentDefaultsView } from "@/lib/agents/agent-defaults-service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { agentWord } from "@/lib/agents/words";
import type { NamespaceKey } from "@/lib/i18n/types";
import {
    AGENT_EFFORTS,
    AGENT_EXECUTIONS,
    AGENT_GATE_MODES,
    AGENT_PUSH_POLICIES,
    AGENT_SHELL_POLICIES,
    type AgentDefaultsInput,
    type AgentEffort,
    type AgentExecution,
    type AgentGateMode,
    type AgentPolicy,
    type AgentPushPolicy,
    type AgentShellPolicy
} from "@polaris/core";

/** What a Select stores for "do not decide this here". Not a valid value of any
 *  setting, so it can never be mistaken for one. */
export const INHERIT = "__inherit__";

/** A three-state choice rendered by a Select, because a switch has two states and
 *  "inherit" is the third one every tier here needs. */
function enigmaChoice(enabled: boolean | null): string {
    if (enabled === null) return INHERIT;
    return enabled ? "on" : "off";
}

/** A tier that decides nothing, which is what one nobody has configured looks
 *  like. */
export function emptyTier(scope: string): AgentDefaultsView {
    return {
        scope,
        execution: null,
        poolId: null,
        poolName: null,
        enigma: core.INHERIT_ENIGMA,
        review: core.INHERIT_REVIEW,
        model: null,
        fallback: null,
        effort: null,
        push: null,
        shell: null,
        publicRepos: null,
        privateRepos: null,
        pullRequests: null,
        issues: null,
        gate: null
    };
}

export interface AgentDefaultsCardProps {
    tier: AgentDefaultsView;
    /** What to call this tier on screen. */
    title: string;
    /** What an inherited value falls through to right now, so the option can say
     *  what it means. */
    inherited: AgentPolicy;
    /** What each automatic-review setting falls through to right now. */
    inheritedReview: core.ResolvedReview;
    /** Named in the copy, so it is clear which screen the fallback comes from. */
    inheritedFrom: string;
    /** The tiers under this one, nearest first: what an unset field resolves to. */
    below?: readonly AgentDefaultsView[];
    /** The model used when no tier names one: the first connected provider's. */
    fallbackModel?: string;
    /** Whose key serves each model prefix, when this screen can say. */
    keys?: Readonly<Record<string, "own" | "instance">>;
    pools: Array<{ id: string; name: string }>;
    providers: string[];
    /** The catalog, read through this screen's own permission - the same
     *  reason `save` is a prop. */
    loadModels: () => Promise<PickerModel[]>;
    /** Stores it. Different screens store to different places, and this is the
     *  only difference between them. */
    save: (input: AgentDefaultsInput) => Promise<{ error?: string }>;
    onChange: (next: AgentDefaultsView) => void;
    /** Absent on a tier that cannot be removed - the catch-all ones, which are
     *  where everything below them inherits from. */
    onRemoved?: (() => void) | undefined;
    onError: (message: string | null) => void;
}

/** What a save writes for a tier, and so what decides whether there is one. */
function storedOf(tier: AgentDefaultsView) {
    return {
        scope: tier.scope,
        execution: tier.execution,
        poolId: tier.poolId,
        model: tier.model,
        fallback: tier.fallback,
        enigma: {
            ...tier.enigma,
            skillsOff: tier.enigma.skillsOff ? [...tier.enigma.skillsOff] : null,
            subagentModels: tier.enigma.subagentModels ?? null
        },
        review: tier.review,
        effort: tier.effort,
        push: tier.push,
        shell: tier.shell,
        publicRepos: tier.publicRepos,
        privateRepos: tier.privateRepos,
        pullRequests: tier.pullRequests,
        issues: tier.issues,
        gate: tier.gate
    };
}

export function AgentDefaultsCard({
    tier,
    title,
    inherited,
    inheritedReview,
    inheritedFrom,
    below = [],
    fallbackModel = "",
    keys,
    pools,
    providers,
    loadModels,
    save: store,
    onChange,
    onRemoved,
    onError
}: AgentDefaultsCardProps) {
    // Drawn only on the Agents screens, which load the `agents` catalog.
    const t = useTranslations("agents");
    const [pending, startTransition] = useTransition();
    const [saved, setSaved] = useState(false);
    // The tier as it is stored: put back to it, the card has nothing to save.
    const [stored, setStored] = useState(tier);
    if (stored.scope !== tier.scope) setStored(tier);
    const unchanged = !isDirty(storedOf(stored), storedOf(tier));

    const first = <K extends "model" | "execution" | "effort" | "push" | "shell">(key: K) =>
        below.map((row) => row[key]).find((value) => value !== null) ?? null;
    const enigmaBelow = core.resolveEnigma(...below.map((row) => row.enigma));
    const belowModel = first("model") ?? (fallbackModel || null);
    const byDefault = (value: string) => t("settingsFields.inherit", { value });
    const word = (set: string, value: string) => agentWord(t, set as "execution", value);
    const belowExecution = first("execution");
    const belowPush = first("push") ?? core.DEFAULT_AGENT_PUSH_POLICY;
    const belowShell = first("shell");
    const enigmaChanged =
        tier.gate !== null ||
        tier.enigma.enabled !== null ||
        tier.enigma.scope !== null ||
        Boolean(tier.enigma.subagentModels);
    const reviewChanged = isDirty(core.INHERIT_REVIEW, tier.review);

    const set = <K extends keyof AgentDefaultsView>(key: K, value: AgentDefaultsView[K]) => {
        setSaved(false);
        onChange({ ...tier, [key]: value });
    };

    /** One field of the Enigma block, leaving the rest of it alone - it is stored
     *  as one value, so setting a field means rewriting the whole thing. */
    const setEnigma = <K extends keyof core.EnigmaSettings>(
        key: K,
        value: core.EnigmaSettings[K]
    ) => {
        setSaved(false);
        onChange({ ...tier, enigma: { ...tier.enigma, [key]: value } });
    };

    const save = () => {
        onError(null);
        const saving = tier;
        startTransition(() => {
            void (async () => {
                const result = await runAction(() => store(storedOf(saving)), onError);
                if (result && !result.error) {
                    setSaved(true);
                    setStored(saving);
                }
            })();
        });
    };

    return (
        <Card>
            <CardBody className="space-y-4">
                <div className="flex items-center gap-2">
                    <p className="flex-1 text-sm font-medium">{title}</p>
                    {onRemoved ? (
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label={t("defaultsCard.removeNamed", { title })}
                            title={t("defaultsCard.remove")}
                            onClick={onRemoved}
                        >
                            <Trash2 className="size-4 shrink-0" />
                        </Button>
                    ) : (
                        <Badge variant="neutral">{t("defaultsCard.inheritsThis")}</Badge>
                    )}
                </div>

                <p className="text-xs text-muted-foreground">
                    {t("defaultsCard.intro", { from: inheritedFrom })}
                </p>

                <Section title={t("repos.model")}>
                    <ModelSummary
                        model={tier.model ?? belowModel}
                        from={
                            tier.model
                                ? t("defaultsCard.fromHere")
                                : first("model")
                                  ? t("defaultsCard.fromBelow", { from: inheritedFrom })
                                  : t("defaultsCard.fromProvider")
                        }
                        keys={keys}
                    />
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field
                        label={t("repos.model")}
                        changed={tier.model !== null}
                        hint={providers.length === 0 ? t("repoDialog.connectProvider") : undefined}
                    >
                        <ModelPicker
                            value={tier.model}
                            onChange={(next) => set("model", next)}
                            load={loadModels}
                            inheritLabel={byDefault(belowModel ?? inheritedFrom)}
                        />
                    </Field>
                    <Field label={t("repoDialog.effort")} changed={tier.effort !== null}>
                        <Select
                            value={tier.effort ?? INHERIT}
                            onValueChange={(next) =>
                                set("effort", next === INHERIT ? null : (next as AgentEffort))
                            }
                            options={[
                                { value: INHERIT, label: byDefault(first("effort") ?? "medium") },
                                ...AGENT_EFFORTS.map((value) => ({ value, label: value }))
                            ]}
                        />
                    </Field>
                    <Field
                        wide
                        label={t("defaultsCard.fallback")}
                        changed={tier.fallback !== null}
                        hint={t("defaultsCard.fallbackHint")}
                    >
                        <ModelFallbackList
                            value={tier.fallback}
                            onChange={(next) => set("fallback", next)}
                            loadModels={loadModels}
                        />
                    </Field>
                </div>
                </Section>

                <Section title={t("defaultsCard.whatTitle")}>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <Field
                            label={t("defaultsCard.publicRepos")}
                            changed={tier.publicRepos !== null}
                        >
                            <BoolSelect
                                value={tier.publicRepos}
                                inherited={inherited.publicRepos}
                                onChange={(next) => set("publicRepos", next)}
                            />
                        </Field>
                        <Field
                            label={t("defaultsCard.privateRepos")}
                            changed={tier.privateRepos !== null}
                        >
                            <BoolSelect
                                value={tier.privateRepos}
                                inherited={inherited.privateRepos}
                                onChange={(next) => set("privateRepos", next)}
                            />
                        </Field>
                        <Field
                            label={t("settingsFields.pullRequests")}
                            changed={tier.pullRequests !== null}
                            hint={t("defaultsCard.pullRequestsHint")}
                        >
                            <BoolSelect
                                value={tier.pullRequests}
                                inherited={inherited.pullRequests}
                                onChange={(next) => set("pullRequests", next)}
                            />
                        </Field>
                        <Field label={t("settingsFields.issues")} changed={tier.issues !== null}>
                            <BoolSelect
                                value={tier.issues}
                                inherited={inherited.issues}
                                onChange={(next) => set("issues", next)}
                            />
                        </Field>
                    </div>

                </Section>

                <Section title={t("defaultsCard.whereTitle")}>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <Field label={t("repos.runsOn")} changed={tier.execution !== null}>
                            <Select
                                value={tier.execution ?? INHERIT}
                                onValueChange={(next) =>
                                    set("execution", next === INHERIT ? null : (next as AgentExecution))
                                }
                                options={[
                                    {
                                        value: INHERIT,
                                        label: byDefault(belowExecution ? word("execution", belowExecution) : t("defaultsCard.automatic"))
                                    },
                                    ...AGENT_EXECUTIONS.map((value) => ({
                                        value,
                                        label: agentWord(t, "execution", value)
                                    }))
                                ]}
                            />
                        </Field>
                        {tier.execution === "runners" ? (
                            <Field
                                label={t("repoDialog.pool")}
                                hint={pools.length === 0 ? t("defaultsCard.noPools") : undefined}
                            >
                                <Select
                                    value={tier.poolId ?? ""}
                                    onValueChange={(next) => set("poolId", next || null)}
                                    placeholder={t("text.pickPool")}
                                    options={pools.map((pool) => ({
                                        value: pool.id,
                                        label: pool.name
                                    }))}
                                />
                            </Field>
                        ) : null}
                        <Field label={t("repoDialog.git")} changed={tier.push !== null}>
                            <Select
                                value={tier.push ?? INHERIT}
                                onValueChange={(next) =>
                                    set("push", next === INHERIT ? null : (next as AgentPushPolicy))
                                }
                                options={[
                                    {
                                        value: INHERIT,
                                        label: byDefault(word("pushPolicy", belowPush))
                                    },
                                    ...AGENT_PUSH_POLICIES.map((value) => ({
                                        value,
                                        label: agentWord(t, "pushPolicy", value)
                                    }))
                                ]}
                            />
                        </Field>
                        <Field label={t("repoDialog.shell")} changed={tier.shell !== null}>
                            <Select
                                value={tier.shell ?? INHERIT}
                                onValueChange={(next) =>
                                    set("shell", next === INHERIT ? null : (next as AgentShellPolicy))
                                }
                                options={[
                                    {
                                        value: INHERIT,
                                        label: byDefault(belowShell ? word("shellPolicy", belowShell) : t("defaultsCard.byVisibility"))
                                    },
                                    ...AGENT_SHELL_POLICIES.map((value) => ({
                                        value,
                                        label: agentWord(t, "shellPolicy", value)
                                    }))
                                ]}
                            />
                        </Field>
                    </div>
                </Section>

                <Folded
                    title="Enigma" // i18n-ignore a product's name
                    changed={enigmaChanged}
                >
                    <Field
                        label={t("settingsFields.gate")}
                        changed={tier.gate !== null}
                        hint={agentWord(t, "gateModeNote", tier.gate ?? inherited.gate)}
                    >
                        <Select
                            value={tier.gate ?? INHERIT}
                            onValueChange={(next) =>
                                set("gate", next === INHERIT ? null : (next as AgentGateMode))
                            }
                            options={[
                                {
                                    value: INHERIT,
                                    label: t("settingsFields.inherit", {
                                        value: agentWord(t, "gateMode", inherited.gate)
                                    })
                                },
                                ...AGENT_GATE_MODES.map((value) => ({
                                    value,
                                    label: agentWord(t, "gateMode", value)
                                }))
                            ]}
                        />
                    </Field>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        {/* The rest of Enigma. The gate above is the field with a
                            minutes-per-run cost on it and keeps its own place; these
                            two are what an operator changes when they are debugging
                            Enigma itself or want a session to start faster. */}
                        <Field
                            label="Enigma" // i18n-ignore a product's name
                            changed={tier.enigma.enabled !== null}
                            hint={t("defaultsCard.enigmaHint")}
                        >
                            <Select
                                value={enigmaChoice(tier.enigma.enabled)}
                                onValueChange={(next) =>
                                    setEnigma("enabled", next === INHERIT ? null : next === "on")
                                }
                                options={[
                                    {
                                        value: INHERIT,
                                        label: byDefault(t(enigmaBelow.enabled ? "settingsFields.on" : "settingsFields.off"))
                                    },
                                    { value: "on", label: t("settingsFields.on") },
                                    { value: "off", label: t("settingsFields.off") }
                                ]}
                            />
                        </Field>
                        <Field
                            label={t("defaultsCard.howMuch")}
                            changed={tier.enigma.scope !== null}
                            hint={t(
                                `defaultsCard.scopeNotes.${tier.enigma.scope ?? enigmaBelow.scope}` as NamespaceKey<"agents">
                            )}
                        >
                            <Select
                                value={tier.enigma.scope ?? INHERIT}
                                onValueChange={(next) =>
                                    setEnigma(
                                        "scope",
                                        next === INHERIT ? null : (next as core.EnigmaScope)
                                    )
                                }
                                options={[
                                    {
                                        value: INHERIT,
                                        label: byDefault(t(`defaultsCard.scopes.${enigmaBelow.scope}` as NamespaceKey<"agents">))
                                    },
                                    ...core.ENIGMA_SCOPES.map((value) => ({
                                        value,
                                        label: t(
                                            `defaultsCard.scopes.${value}` as NamespaceKey<"agents">
                                        )
                                    }))
                                ]}
                            />
                        </Field>
                        <Field
                            label={t("defaultsCard.subagents")}
                            changed={Boolean(tier.enigma.subagentModels)}
                            hint={t("defaultsCard.subagentsHint")}
                        >
                            <Select
                                value={tier.enigma.subagentModels?.mode ?? INHERIT}
                                onValueChange={(next) =>
                                    setEnigma(
                                        "subagentModels",
                                        next === INHERIT
                                            ? null
                                            : {
                                                  mode: next === "one" ? "one" : "task",
                                                  model:
                                                      next === "one"
                                                          ? (tier.enigma.subagentModels?.model ?? "")
                                                          : ""
                                              }
                                    )
                                }
                                options={[
                                    {
                                        value: INHERIT,
                                        label: byDefault(t(enigmaBelow.subagentModels?.mode === "one" ? "defaultsCard.subagentsOne" : "defaultsCard.subagentsTask"))
                                    },
                                    { value: "task", label: t("defaultsCard.subagentsTask") },
                                    { value: "one", label: t("defaultsCard.subagentsOne") }
                                ]}
                            />
                        </Field>
                        {tier.enigma.subagentModels?.mode === "one" ? (
                            <Field
                                label={t("defaultsCard.subagentModel")}
                                hint={t("defaultsCard.subagentModelHint")}
                            >
                                <Input
                                    value={tier.enigma.subagentModels.model}
                                    maxLength={100}
                                    aria-label={t("defaultsCard.subagentModel")}
                                    onChange={(event) =>
                                        setEnigma("subagentModels", {
                                            mode: "one",
                                            model: event.target.value.trim()
                                        })
                                    }
                                />
                            </Field>
                        ) : null}
                    </div>

                </Folded>

                <Folded title={t("review.title")} changed={reviewChanged}>
                    <p className="text-xs text-muted-foreground">{t("review.intro")}</p>
                    <ReviewFields
                        value={tier.review}
                        inherited={inheritedReview}
                        onChange={(next) => set("review", next)}
                    />
                    <ReviewOutputFields
                        value={tier.review}
                        inherited={inheritedReview}
                        onChange={(next) => set("review", next)}
                    />
                </Folded>

                <div className="flex flex-wrap items-center justify-end gap-3">
                    {saved ? (
                        <span className="text-xs text-success">{t("defaultsCard.saved")}</span>
                    ) : null}
                    <Button size="sm" onClick={save} disabled={pending || unchanged}>
                        {pending ? t("rules.saving") : t("rules.save")}
                    </Button>
                </div>
            </CardBody>
        </Card>
    );
}

/** What the chosen setting comes to: the model, why, and whose key pays. */
export function ModelSummary({
    model,
    from,
    keys
}: {
    model: string | null;
    from: string;
    keys?: Readonly<Record<string, "own" | "instance">> | undefined;
}) {
    const t = useTranslations("agents");
    if (!model) return <p className="text-sm text-warning">{t("repoDialog.connectProvider")}</p>;
    const provider = model.split("/")[0]!;
    const source = keys?.[provider];
    // A model group (model groups' pickers) would be named here in place of a key.
    return (
        <div className="min-w-0 rounded-md bg-muted/40 px-3 py-2">
            <p className="min-w-0 truncate font-mono text-sm font-medium" title={model}>
                {model}
            </p>
            <p className="text-xs text-muted-foreground">
                {from}
                {keys
                    ? ` - ${t(source ? `defaultsCard.key.${source}` : "defaultsCard.key.none", { provider })}`
                    : null}
            </p>
        </div>
    );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
            <h3 className="text-sm font-semibold">{title}</h3>
            {children}
        </section>
    );
}

/** A section that stays out of the way until something in it is decided here. */
function Folded({
    title,
    changed,
    children
}: {
    title: string;
    changed: boolean;
    children: React.ReactNode;
}) {
    const t = useTranslations("agents");
    // Opened by what was stored; after that it is the reader's to open and close.
    const [startsOpen] = useState(changed);
    return (
        <details className="min-w-0 border-t border-border pt-4" open={startsOpen}>
            <summary className="cursor-pointer text-sm font-semibold">
                {title}
                {changed ? (
                    <Badge variant="neutral" className="ms-2">
                        {t("defaultsCard.changed")}
                    </Badge>
                ) : null}
            </summary>
            <div className="mt-3 flex min-w-0 flex-col gap-3">{children}</div>
        </details>
    );
}

function Field({
    label,
    hint,
    wide,
    changed,
    children
}: {
    /** Decided on this tier rather than left to its default. */
    changed?: boolean;
    label: string;
    hint?: string;
    /** Spans the pair of columns the grid lays the rest out in - for a control
     *  that is a list rather than one value. */
    wide?: boolean;
    children: React.ReactNode;
}) {
    const t = useTranslations("agents");
    return (
        <div className={wide ? "space-y-1 sm:col-span-2" : "space-y-1"}>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2">
                <label className="min-w-0 text-sm font-medium">{label}</label>
                {changed ? <Badge variant="neutral">{t("defaultsCard.changed")}</Badge> : null}
            </div>
            {children}
            {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
        </div>
    );
}

function BoolSelect({
    value,
    inherited,
    onChange
}: {
    value: boolean | null;
    inherited: boolean;
    onChange: (next: boolean | null) => void;
}) {
    const t = useTranslations("agents");
    const yesNo = (on: boolean) => (on ? t("settingsFields.on") : t("settingsFields.off"));
    return (
        <Select
            value={value === null ? INHERIT : String(value)}
            onValueChange={(next) => onChange(next === INHERIT ? null : next === "true")}
            options={[
                { value: INHERIT, label: t("settingsFields.inherit", { value: yesNo(inherited) }) },
                { value: "true", label: t("settingsFields.on") },
                { value: "false", label: t("settingsFields.off") }
            ]}
        />
    );
}
