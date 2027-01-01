"use client";

/**
 * One rule, written. The simple view covers "look for this, do that"; the
 * advanced one holds everything a rule can say.
 */

import { RuleTry } from "./rule-try";
import { Conditions } from "./conditions";
import { Field, Pick, Ticks } from "./fields";
import type { ScopeInput } from "@/lib/polar/rules/access";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useEffect, useRef, useState, useTransition } from "react";
import { DETECTORS, type DetectorId } from "@/lib/polar/rules/detectors";
import {
    ruleSubjectsAction,
    saveRuleAction,
    type RuleSubjects
} from "@/app/(app)/polar/settings/rules-actions";
import {
    ACTIONS,
    isGroup,
    MODES,
    PHASES,
    ruleInputSchema,
    type Action,
    type Definition,
    type Mode,
    type RuleInput
} from "@/lib/polar/rules/schema";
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
    ListField,
    SegmentedControl,
    Select,
    Textarea
} from "@polaris/ui";

/** Whether the simple view can show the rule without losing any of it. */
export function isSimple(definition: Definition): boolean {
    const { when, who, providers, models } = definition;
    const leaves = when.conditions;
    return (
        (when.match === "any" || leaves.length <= 1) &&
        when.match !== "none" &&
        leaves.every(
            (entry) => !isGroup(entry) && (entry.type === "detector" || entry.type === "contains")
        ) &&
        leaves.filter((entry) => !isGroup(entry) && entry.type === "contains").length <= 1 &&
        !providers.length &&
        !models.length &&
        Object.values(who).every((list) => !list.length)
    );
}

const NONE: RuleSubjects = { teams: [], users: [], apiKeys: [], agents: [], providers: [] };

export function RuleEditor({
    scope,
    initial,
    existing,
    onClose,
    onSaved
}: {
    scope: ScopeInput;
    initial: RuleInput;
    existing: { id: string; version: number } | null;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useTranslations("polar");
    const [name, setName] = useState(initial.name);
    const [mode, setMode] = useState<Mode>(initial.mode);
    const [rule, setRule] = useState<Definition>(initial.definition);
    const [view, setView] = useState<"simple" | "advanced">(
        isSimple(initial.definition) ? "simple" : "advanced"
    );
    const [tried, setTried] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [subjects, setSubjects] = useState<RuleSubjects>(NONE);
    const [pending, start] = useTransition();
    const searching = useRef<ReturnType<typeof setTimeout>>(undefined);
    const set = (part: Partial<Definition>) => setRule((current) => ({ ...current, ...part }));

    const load = (query: string) => {
        void ruleSubjectsAction(scope, query)
            .then((answer) => {
                if (!answer.ok) return;
                // Names already chosen stay readable after a narrower search.
                setSubjects((current) => {
                    const merge = <T extends { id: string }>(old: T[], next: T[]) => [
                        ...next,
                        ...old.filter((entry) => !next.some((other) => other.id === entry.id))
                    ];
                    return {
                        teams: merge(current.teams, answer.value.teams),
                        users: merge(current.users, answer.value.users),
                        apiKeys: merge(current.apiKeys, answer.value.apiKeys),
                        agents: merge(current.agents, answer.value.agents),
                        providers: answer.value.providers
                    };
                });
            })
            .catch(() => undefined);
    };
    const search = (query: string) => {
        clearTimeout(searching.current);
        searching.current = setTimeout(() => load(query), 250);
    };
    useEffect(() => {
        load("");
        return () => clearTimeout(searching.current);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for this list
    }, []);

    const draft = { name, mode, definition: rule };
    const checked = ruleInputSchema.safeParse(draft);
    const problems = checked.success ? [] : checked.error.issues;
    const problem = (field: string): string | undefined => {
        if (!tried) return undefined;
        const issue = problems.find((entry) => entry.path.includes(field));
        if (!issue) return undefined;
        if (issue.code === "custom") return t(`rules.problems.${issue.message}` as never);
        return field === "name" || field === "phases"
            ? t(`rules.problems.${field}`)
            : t("rules.problems.other");
    };

    const save = () => {
        setTried(true);
        if (!checked.success) return;
        start(async () => {
            const answer = await saveRuleAction(scope, checked.data, existing).catch(() => null);
            if (answer?.ok) return onSaved();
            setError(t(`rules.errors.${answer?.error ?? "failed"}`));
        });
    };

    const found = rule.when.conditions.flatMap((entry) =>
        !isGroup(entry) && entry.type === "detector" ? [entry.detector] : []
    );
    const words = rule.when.conditions.flatMap((entry) =>
        !isGroup(entry) && entry.type === "contains" ? entry.values : []
    );
    const look = (detectors: DetectorId[], values: string[]) =>
        set({
            when: {
                match: "any",
                conditions: [
                    ...detectors.map((detector) => ({ type: "detector" as const, detector })),
                    ...(values.length ? [{ type: "contains" as const, values }] : [])
                ]
            }
        });

    const models = subjects.providers
        .filter((provider) => !rule.providers.length || rule.providers.includes(provider.id))
        .flatMap((provider) => provider.models);
    const route = rule.routeTo ?? { provider: "", model: "" };

    return (
        <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
            <DialogContent className="max-w-2xl">
                <DialogHeader>
                    <DialogTitle>
                        {existing ? t("rules.editor.editTitle") : t("rules.editor.newTitle")}
                    </DialogTitle>
                    <DialogDescription>{t("rules.editor.description")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        save();
                    }}
                >
                    <SegmentedControl<"simple" | "advanced">
                        size="sm"
                        className="self-start"
                        value={view}
                        aria-label={t("rules.editor.level")}
                        onValueChange={setView}
                        options={[
                            {
                                value: "simple",
                                label: t("rules.editor.simple"),
                                disabled: !isSimple(rule)
                            },
                            { value: "advanced", label: t("rules.editor.advanced") }
                        ]}
                    />
                    <Field label={t("rules.editor.name")} error={problem("name")}>
                        <Input
                            value={name}
                            maxLength={80}
                            autoFocus
                            aria-label={t("rules.editor.name")}
                            onChange={(event) => setName(event.target.value)}
                        />
                    </Field>
                    {view === "simple" ? (
                        <>
                            <Field label={t("rules.editor.lookFor")} error={problem("when")}>
                                <Ticks
                                    value={found}
                                    onChange={(next) => look(next, words)}
                                    options={DETECTORS.map((value) => ({
                                        value,
                                        label: t(`rules.detectors.${value}`)
                                    }))}
                                />
                            </Field>
                            <Field label={t("rules.editor.words")}>
                                <ListField
                                    value={words}
                                    max={100}
                                    maxLength={200}
                                    aria-label={t("rules.editor.words")}
                                    placeholder={t("rules.editor.wordsHint")}
                                    onChange={(next) => look(found, next)}
                                />
                            </Field>
                        </>
                    ) : (
                        <Field label={t("rules.editor.conditions")} error={problem("when")}>
                            <Conditions
                                group={rule.when}
                                onChange={(when) => set({ when: when as Definition["when"] })}
                            />
                        </Field>
                    )}
                    <Field label={t("rules.editor.where")} error={problem("phases")}>
                        <Ticks
                            value={rule.phases}
                            onChange={(phases) => set({ phases })}
                            options={PHASES.map((value) => ({
                                value,
                                label: t(`rules.phases.${value}`)
                            }))}
                        />
                    </Field>
                    <Field label={t("rules.editor.then")}>
                        <Select
                            value={rule.action}
                            aria-label={t("rules.editor.then")}
                            onValueChange={(action) => set({ action: action as Action })}
                            options={ACTIONS.map((value) => ({
                                value,
                                label: t(`rules.actions.${value}`)
                            }))}
                        />
                    </Field>
                    {rule.action === "block" || rule.action === "ask" ? (
                        <Field
                            label={t("rules.editor.message")}
                            hint={t("rules.editor.messageHint")}
                        >
                            <Textarea
                                rows={2}
                                maxLength={500}
                                value={rule.message}
                                aria-label={t("rules.editor.message")}
                                onChange={(event) => set({ message: event.target.value })}
                            />
                        </Field>
                    ) : null}
                    {rule.action === "redact" ? (
                        <label className="flex items-center gap-2 text-[0.8125rem]">
                            <Checkbox
                                checked={rule.restore}
                                onChange={(event) => set({ restore: event.target.checked })}
                            />
                            {t("rules.editor.restore")}
                        </label>
                    ) : null}
                    {rule.action === "route" ? (
                        <Field label={t("rules.editor.routeTo")} error={problem("routeTo")}>
                            <div className="grid gap-2 sm:grid-cols-2">
                                <Select
                                    value={route.provider}
                                    placeholder={t("rules.editor.providers")}
                                    aria-label={t("rules.editor.providers")}
                                    onValueChange={(provider) =>
                                        set({ routeTo: { provider, model: "" } })
                                    }
                                    options={subjects.providers.map((entry) => ({
                                        value: entry.id,
                                        label: entry.label
                                    }))}
                                />
                                <Select
                                    value={route.model}
                                    placeholder={t("rules.editor.models")}
                                    aria-label={t("rules.editor.models")}
                                    disabled={!route.provider}
                                    onValueChange={(model) => set({ routeTo: { ...route, model } })}
                                    options={(
                                        subjects.providers.find(
                                            (entry) => entry.id === route.provider
                                        )?.models ?? []
                                    ).map((entry) => ({ value: entry.id, label: entry.label }))}
                                />
                            </div>
                        </Field>
                    ) : null}
                    {view === "advanced" ? (
                        <>
                            <p className="text-[0.6875rem] text-foreground-subtle">
                                {t("rules.editor.everyone")}
                            </p>
                            {(["teams", "users", "apiKeys", "agents"] as const)
                                .filter((kind) =>
                                    scope.level === "user"
                                        ? kind === "apiKeys" || kind === "agents"
                                        : true
                                )
                                .map((kind) => (
                                    <Pick
                                        key={kind}
                                        label={t(`rules.editor.${kind}`)}
                                        options={subjects[kind]}
                                        value={rule.who[kind]}
                                        onSearch={search}
                                        onChange={(next) =>
                                            set({ who: { ...rule.who, [kind]: next } })
                                        }
                                    />
                                ))}
                            <Pick
                                label={t("rules.editor.providers")}
                                options={subjects.providers}
                                value={rule.providers}
                                onChange={(providers) => set({ providers })}
                            />
                            <Pick
                                label={t("rules.editor.models")}
                                options={models}
                                value={rule.models}
                                onChange={(next) => set({ models: next })}
                            />
                        </>
                    ) : null}
                    <Field label={t("rules.editor.state")}>
                        <SegmentedControl<Mode>
                            size="sm"
                            className="self-start"
                            value={mode}
                            aria-label={t("rules.editor.state")}
                            onValueChange={setMode}
                            options={MODES.map((value) => ({
                                value,
                                label: t(`rules.modes.${value}`)
                            }))}
                        />
                    </Field>
                    {checked.success ? (
                        <RuleTry
                            scope={scope}
                            draft={{ id: existing?.id ?? "draft", rule: checked.data }}
                        />
                    ) : null}
                    {error ? <p className="text-[0.8125rem] text-danger">{error}</p> : null}
                    <DialogFooter>
                        <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
                            {t("rules.editor.cancel")}
                        </Button>
                        <Button type="submit" disabled={pending}>
                            {pending ? t("rules.editor.saving") : t("rules.editor.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
