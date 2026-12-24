"use client";

/**
 * A repository's rules: the ordered list, the form that adds or edits one, and
 * the switch that makes GitHub require the check.
 */

import { useEffect, useState } from "react";
import { runAction } from "@/lib/run-action";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AgentRepoView } from "@/lib/agents/agent-repo-service";
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";
import { rulesRequirementAction, saveRepoRulesAction } from "./rules-actions";
import {
    RULE_KIND_ACTIONS,
    RULE_KINDS,
    ruleSchema,
    type Rule,
    type RuleAction,
    type RuleKind
} from "@polaris/core";
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    settingType,
    Switch,
    Textarea
} from "@polaris/ui";

interface Draft {
    id: string;
    name: string;
    message: string;
    kind: RuleKind;
    action: RuleAction;
    paths: string;
    others: string;
    pattern: string;
    maxLines: string;
    names: string;
}

const EMPTY: Omit<Draft, "id"> = {
    name: "",
    message: "",
    kind: "path",
    action: "block",
    paths: "",
    others: "",
    pattern: "",
    maxLines: "",
    names: ""
};

const lines = (text: string) =>
    text
        .split("\n")
        .map((row) => row.trim())
        .filter(Boolean);

function draftOf(rule: Rule): Draft {
    return {
        ...EMPTY,
        id: rule.id,
        name: rule.name,
        message: rule.message,
        kind: rule.kind,
        action: rule.action,
        paths: "paths" in rule ? rule.paths.join("\n") : "",
        others: rule.kind === "together" ? rule.others.join("\n") : "",
        pattern: rule.kind === "pattern" || rule.kind === "command" ? rule.pattern : "",
        maxLines: rule.kind === "size" ? String(rule.maxLines) : "",
        names: rule.kind === "dependency" || rule.kind === "tool" ? rule.names.join("\n") : ""
    };
}

/** The rule a draft describes, with only its matcher's own fields. */
function ruleOf(draft: Draft) {
    const own = {
        path: { paths: lines(draft.paths) },
        pattern: { pattern: draft.pattern, paths: lines(draft.paths) },
        together: { paths: lines(draft.paths), others: lines(draft.others) },
        size: { maxLines: Number(draft.maxLines), paths: lines(draft.paths) },
        dependency: { names: lines(draft.names) },
        command: { pattern: draft.pattern },
        tool: { names: lines(draft.names) }
    }[draft.kind];
    const { id, name, message, kind, action } = draft;
    return ruleSchema.safeParse({ id, name, message, kind, action, ...own });
}

export function RulesSection({
    repo,
    canManage,
    stored
}: {
    repo: AgentRepoView;
    canManage: boolean;
    stored: { rules: Rule[]; broken: boolean };
}) {
    const t = useTranslations("agents");
    const [rules, setRules] = useState(stored.rules);
    const [draft, setDraft] = useState<Draft | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    /** Show the new list at once, and put the old one back if it is refused. */
    const save = async (next: Rule[]) => {
        const before = rules;
        setRules(next);
        setSaving(true);
        setError(null);
        const result = await runAction(
            () => saveRepoRulesAction({ repoId: repo.id, rules: next }),
            setError
        );
        setSaving(false);
        if (result && !result.error) return;
        setRules(before);
        if (result?.error) setError(result.error);
    };

    const move = (index: number, by: number) => {
        const next = [...rules];
        next.splice(index + by, 0, ...next.splice(index, 1));
        void save(next);
    };

    const locked = !canManage || saving;

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <div className="flex min-w-0 flex-col gap-1">
                <h2 className={cn(settingType.title, "font-semibold")}>
                    {t("repoPage.sections.rules")}
                </h2>
                <p className={settingType.hint}>{t("repoPage.intros.rules")}</p>
                <p className={settingType.hint}>{t("guardrails.sessionNote")}</p>
            </div>
            {!canManage ? <p className={settingType.hint}>{t("repoPage.readOnly")}</p> : null}
            {stored.broken ? (
                <p role="alert" className={settingType.error}>
                    {t("guardrails.broken")}
                </p>
            ) : null}
            {rules.length === 0 ? (
                <p className={settingType.hint}>{t("guardrails.empty")}</p>
            ) : (
                <ol className="m-0 flex list-none flex-col divide-y divide-border rounded-lg border border-border p-0">
                    {rules.map((rule, index) => (
                        <li
                            key={rule.id}
                            className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2"
                        >
                            <span className={settingType.hint}>{index + 1}</span>
                            <div className="flex min-w-0 flex-[1_1_12rem] flex-col">
                                <span
                                    className={cn("truncate", settingType.title)}
                                    title={rule.name}
                                >
                                    {rule.name}
                                </span>
                                <span
                                    className={`truncate ${settingType.hint}`}
                                    title={rule.message}
                                >
                                    {t(`guardrails.actions.${rule.action}`)} ·{" "}
                                    {t(`guardrails.kinds.${rule.kind}`)}
                                </span>
                            </div>
                            {canManage ? (
                                <div className="flex shrink-0 items-center gap-1">
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label={t("guardrails.up")}
                                        disabled={locked || index === 0}
                                        onClick={() => move(index, -1)}
                                    >
                                        <ArrowUp className="size-4 shrink-0" />
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label={t("guardrails.down")}
                                        disabled={locked || index === rules.length - 1}
                                        onClick={() => move(index, 1)}
                                    >
                                        <ArrowDown className="size-4 shrink-0" />
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label={t("guardrails.edit")}
                                        disabled={locked}
                                        onClick={() => setDraft(draftOf(rule))}
                                    >
                                        <Pencil className="size-4 shrink-0" />
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label={t("guardrails.delete")}
                                        disabled={locked}
                                        onClick={() =>
                                            void save(rules.filter((one) => one.id !== rule.id))
                                        }
                                    >
                                        <Trash2 className="size-4 shrink-0" />
                                    </Button>
                                </div>
                            ) : null}
                        </li>
                    ))}
                </ol>
            )}
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            {canManage ? (
                <div>
                    <Button
                        variant="secondary"
                        disabled={saving}
                        onClick={() => setDraft({ ...EMPTY, id: crypto.randomUUID() })}
                    >
                        <Plus className="size-4 shrink-0" />
                        {t("guardrails.add")}
                    </Button>
                </div>
            ) : null}
            {canManage ? <Requirement repoId={repo.id} /> : null}
            {draft ? (
                <RuleDialog
                    draft={draft}
                    editing={rules.some((rule) => rule.id === draft.id)}
                    onChange={setDraft}
                    onClose={() => setDraft(null)}
                    onSave={(rule) => {
                        setDraft(null);
                        void save(
                            rules.some((one) => one.id === rule.id)
                                ? rules.map((one) => (one.id === rule.id ? rule : one))
                                : [...rules, rule]
                        );
                    }}
                />
            ) : null}
        </div>
    );
}

/** Whether GitHub refuses a merge that has not passed, read after first paint. */
function Requirement({ repoId }: { repoId: string }) {
    const t = useTranslations("agents");
    const [required, setRequired] = useState<boolean | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(true);

    const ask = async (want?: boolean) => {
        setBusy(true);
        setError(null);
        const result = await runAction(
            () =>
                rulesRequirementAction({
                    repoId,
                    ...(want === undefined ? {} : { required: want })
                }),
            setError
        );
        setBusy(false);
        if (!result) return;
        if ("error" in result) setError(t("guardrails.requireFailed", { reason: result.error }));
        else setRequired(result.required);
    };

    useEffect(() => {
        void ask();
        // Asked once for this repository.
    }, [repoId]);

    return (
        <div className="flex min-w-0 flex-col gap-1 border-t border-border pt-3">
            <label className="flex items-center justify-between gap-3">
                <span className={cn("min-w-0 flex-1", settingType.title)}>
                    {t("guardrails.require")}
                </span>
                <Switch
                    aria-label={t("guardrails.require")}
                    checked={required === true}
                    disabled={busy || required === null}
                    onChange={(next) => void ask(next)}
                />
            </label>
            <p className={settingType.hint}>{t("guardrails.requireHint")}</p>
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
        </div>
    );
}

function RuleDialog({
    draft,
    editing,
    onChange,
    onClose,
    onSave
}: {
    draft: Draft;
    editing: boolean;
    onChange: (draft: Draft) => void;
    onClose: () => void;
    onSave: (rule: Rule) => void;
}) {
    const t = useTranslations("agents");
    const parsed = ruleOf(draft);
    const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
    // A half-typed pattern is incomplete; only one that cannot compile is wrong.
    const badPattern =
        (draft.kind === "pattern" || draft.kind === "command") &&
        draft.pattern !== "" &&
        !parsed.success &&
        parsed.error.issues.some((issue) => issue.path[0] === "pattern");

    const area = (key: "paths" | "others" | "names", label: string, hint?: string) => (
        <label className={cn("flex min-w-0 flex-col gap-1", settingType.body)}>
            {label}
            <Textarea
                rows={3}
                value={draft[key]}
                onChange={(event) => set({ [key]: event.target.value })}
            />
            {hint ? <span className={settingType.hint}>{hint}</span> : null}
        </label>
    );

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>
                        {t(editing ? "guardrails.editTitle" : "guardrails.add")}
                    </DialogTitle>
                </DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (parsed.success) onSave(parsed.data as Rule);
                    }}
                >
                    <label className={cn("flex min-w-0 flex-col gap-1", settingType.body)}>
                        {t("guardrails.name")} *
                        <Input
                            value={draft.name}
                            maxLength={100}
                            onChange={(event) => set({ name: event.target.value })}
                        />
                    </label>
                    <div className={cn("flex min-w-0 flex-col gap-1", settingType.body)}>
                        {t("guardrails.kind")}
                        <Select
                            value={draft.kind}
                            onValueChange={(next) => {
                                const kind = next as RuleKind;
                                set({ kind, action: RULE_KIND_ACTIONS[kind][0]! });
                            }}
                            options={RULE_KINDS.map((value) => ({
                                value,
                                label: t(`guardrails.kinds.${value}`)
                            }))}
                        />
                    </div>
                    {RULE_KIND_ACTIONS[draft.kind].length > 1 ? (
                        <div className={cn("flex min-w-0 flex-col gap-1", settingType.body)}>
                            {t("guardrails.action")}
                            <Select
                                value={draft.action}
                                onValueChange={(next) => set({ action: next as RuleAction })}
                                options={RULE_KIND_ACTIONS[draft.kind].map((value) => ({
                                    value,
                                    label: t(`guardrails.actions.${value}`)
                                }))}
                            />
                        </div>
                    ) : null}
                    {draft.kind === "pattern" || draft.kind === "command" ? (
                        <label className={cn("flex min-w-0 flex-col gap-1", settingType.body)}>
                            {t("guardrails.pattern")} *
                            <Input
                                value={draft.pattern}
                                maxLength={500}
                                aria-invalid={badPattern}
                                onChange={(event) => set({ pattern: event.target.value })}
                            />
                            {badPattern ? (
                                <span className={settingType.error}>
                                    {t("guardrails.errors.pattern")}
                                </span>
                            ) : null}
                        </label>
                    ) : null}
                    {draft.kind === "size" ? (
                        <label className={cn("flex min-w-0 flex-col gap-1", settingType.body)}>
                            {t("guardrails.maxLines")} *
                            <Input
                                type="number"
                                min={1}
                                value={draft.maxLines}
                                onChange={(event) => set({ maxLines: event.target.value })}
                            />
                        </label>
                    ) : null}
                    {draft.kind === "command"
                        ? null
                        : draft.kind === "tool"
                          ? area("names", `${t("guardrails.tools")} *`, t("guardrails.namesHint"))
                          : draft.kind === "dependency"
                            ? area("names", `${t("guardrails.names")} *`, t("guardrails.namesHint"))
                            : area(
                                  "paths",
                                  draft.kind === "pattern" || draft.kind === "size"
                                      ? t("guardrails.onlyIn")
                                      : `${t("guardrails.paths")} *`,
                                  t("guardrails.pathsHint")
                              )}
                    {draft.kind === "together"
                        ? area("others", `${t("guardrails.others")} *`)
                        : null}
                    <label className={cn("flex min-w-0 flex-col gap-1", settingType.body)}>
                        {t("guardrails.message")} *
                        <Input
                            value={draft.message}
                            maxLength={500}
                            onChange={(event) => set({ message: event.target.value })}
                        />
                        <span className={settingType.hint}>{t("guardrails.messageHint")}</span>
                    </label>
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {t("guardrails.cancel")}
                        </Button>
                        <Button type="submit" disabled={!parsed.success}>
                            {t("guardrails.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
