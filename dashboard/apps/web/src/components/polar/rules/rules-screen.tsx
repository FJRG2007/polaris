"use client";

/**
 * Polar settings > Rules: the list in the order it is walked, its log, a box to
 * try text against it, and each rule's history.
 */

import { useDisplayFormat } from "@/components/display-format";
import { RuleLog } from "./rule-log";
import { RuleTry } from "./rule-try";
import { RuleEditor } from "./rule-editor";
import { ChecksPanel } from "./checks-panel";
import type { VersionView } from "@/lib/polar/rules/store";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { History, Pencil, ShieldCheck, Trash2 } from "lucide-react";
import * as actions from "@/app/(app)/polar/settings/rules-actions";
import type { Mode, Rule, RuleInput } from "@/lib/polar/rules/schema";
import type { RulesResult } from "@/lib/polar/rules/result";
import type { ScopeChoice, ScopeInput } from "@/lib/polar/rules/access";
import { emptyDefinition, preset, PRESETS } from "@/lib/polar/rules/presets";
import {
    Badge,
    Button,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    EmptyState,
    REORDER_ITEM_CLASS,
    ReorderHandle,
    reorderItem,
    SegmentedControl,
    Select,
    Skeleton,
    cn
} from "@polaris/ui";

const GROUP = "polar-rules";
type Editing = { initial: RuleInput; existing: { id: string; version: number } | null };

const inputOf = ({ name, mode, definition }: Rule): RuleInput => ({ name, mode, definition });

/** One that no longer reads is written again, for whoever it still names. */
function rewriteOf({ name, definition: { who, providers, models } }: Rule): RuleInput {
    return { name, mode: "monitor", definition: { ...emptyDefinition(), who, providers, models } };
}

const keyOf = (scope: ScopeChoice) => `${scope.level}:${scope.ownerId}`;

export function RulesScreen({ scopes, readOnly }: { scopes: ScopeChoice[]; readOnly: boolean }) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const [chosen, setChosen] = useState(keyOf(scopes[0]!));
    const choice = scopes.find((entry) => keyOf(entry) === chosen) ?? scopes[0]!;
    const scope = useMemo<ScopeInput>(
        () =>
            choice.level === "org"
                ? { level: "org", ownerId: choice.ownerId }
                : { level: choice.level },
        [choice.level, choice.ownerId]
    );
    const [opened, setTab] = useState<"rules" | "log" | "checks">("rules");
    // A person's own list has no outside service to ask.
    const tab = choice.level === "user" && opened === "checks" ? "rules" : opened;
    const [page, setPage] = useState<actions.RulesPage | null>(null);
    const [failed, setFailed] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [editing, setEditing] = useState<Editing | null>(null);
    const [deleting, setDeleting] = useState<Rule | null>(null);
    const [deletePending, setDeletePending] = useState(false);
    const [history, setHistory] = useState<Rule | null>(null);
    const [versions, setVersions] = useState<VersionView[] | null>(null);

    const asked = useRef(0);
    const load = useCallback(async () => {
        const turn = ++asked.current;
        const answer = await actions.rulesPageAction(scope).catch(() => null);
        // Another list was chosen while this one was read.
        if (turn !== asked.current) return;
        setFailed(!answer?.ok);
        if (answer?.ok) setPage(answer.value);
    }, [scope]);
    useEffect(() => {
        setPage(null);
        setError(null);
        void load();
    }, [load]);

    /** A change made: its refusal said, and the list read again either way. */
    const after = async (run: Promise<RulesResult<null>>) => {
        const answer = await run.catch(() => null);
        setError(answer?.ok ? null : t(`rules.errors.${answer?.error ?? "failed"}`));
        await load();
        return Boolean(answer?.ok);
    };

    /** The list as it will be, shown while the server is told. */
    const move = (id: string, onto: string) => {
        if (!page || id === onto) return;
        const rules = [...page.rules];
        const from = rules.findIndex((rule) => rule.id === id);
        const to = rules.findIndex((rule) => rule.id === onto);
        if (from < 0 || to < 0) return;
        rules.splice(to, 0, ...rules.splice(from, 1));
        setPage({ ...page, rules });
        void after(
            actions.reorderRulesAction(
                scope,
                rules.map((rule) => rule.id)
            )
        );
    };

    const setMode = (rule: Rule, mode: Mode) =>
        void after(
            actions.saveRuleAction(
                scope,
                { ...inputOf(rule), mode },
                { id: rule.id, version: rule.version }
            )
        );

    const openHistory = (rule: Rule) => {
        setHistory(rule);
        setVersions(null);
        void actions
            .ruleVersionsAction(scope, rule.id)
            .then((answer) => setVersions(answer.ok ? answer.value : []));
    };

    const newRule = () =>
        setEditing({
            initial: { name: "", mode: "monitor", definition: emptyDefinition() },
            existing: null
        });

    const starters = (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" disabled={readOnly}>
                    {t("rules.startFrom")}
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
                {PRESETS.map((id) => (
                    <DropdownMenuItem
                        key={id}
                        onSelect={() =>
                            setEditing({
                                initial: preset(
                                    id,
                                    t(`rules.presets.${id}`),
                                    t("rules.presets.commandsMessage")
                                ),
                                existing: null
                            })
                        }
                    >
                        {t(`rules.presets.${id}`)}
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <p className="text-[0.8125rem] text-muted-foreground">{t("rules.intro")}</p>
            <div className="flex flex-wrap items-center gap-2">
                {scopes.length > 1 ? (
                    <Select
                        className="w-48 max-w-full"
                        value={chosen}
                        aria-label={t("rules.scopes.label")}
                        onValueChange={setChosen}
                        options={scopes.map((entry) => ({
                            value: keyOf(entry),
                            label:
                                entry.level === "org"
                                    ? entry.name
                                    : t(`rules.scopes.${entry.level}`)
                        }))}
                    />
                ) : null}
                <SegmentedControl<"rules" | "log" | "checks">
                    size="sm"
                    value={tab}
                    aria-label={t("rules.title")}
                    onValueChange={setTab}
                    options={[
                        { value: "rules", label: t("rules.tabs.rules") },
                        { value: "log", label: t("rules.tabs.log") },
                        ...(choice.level === "user" ? [] : [{ value: "checks" as const, label: t("rules.tabs.checks") }])
                    ]}
                />
                {tab === "rules" ? (
                    <div className="ms-auto flex flex-wrap gap-2">
                        {starters}
                        <Button size="sm" disabled={readOnly} onClick={newRule}>
                            {t("rules.new")}
                        </Button>
                    </div>
                ) : null}
            </div>
            {choice.level === "user" ? (
                <p className="text-[0.6875rem] text-foreground-subtle">{t("rules.scopes.above")}</p>
            ) : null}
            {error ? (
                <p role="alert" className="text-[0.8125rem] text-danger">
                    {error}
                </p>
            ) : null}
            {failed && tab !== "checks" ? (
                <p className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-danger">
                    {t("rules.loadFailed")}
                    <Button variant="outline" size="sm" onClick={() => void load()}>
                        {t("rules.retry")}
                    </Button>
                </p>
            ) : null}
            {!page && !failed && tab !== "checks" ? <Skeleton className="h-40 w-full" /> : null}
            {tab === "checks" ? <ChecksPanel key={`checks-${chosen}`} scope={scope} readOnly={readOnly} /> : null}
            {page && tab === "log" ? (
                <RuleLog
                    key={chosen}
                    scope={scope}
                    rules={page.rules}
                    retentionDays={page.retentionDays}
                />
            ) : null}
            {page && tab === "rules" ? (
                <>
                    {page.rules.length === 0 ? (
                        <EmptyState
                            icon={<ShieldCheck className="size-5" />}
                            title={t("rules.empty.title")}
                            description={t("rules.empty.body")}
                        />
                    ) : (
                        <ul className="flex min-w-0 flex-col gap-2">
                            {page.rules.map((rule, index) => (
                                <li
                                    key={rule.id}
                                    {...reorderItem(GROUP, rule.id)}
                                    className={cn(
                                        "flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border p-2.5",
                                        REORDER_ITEM_CLASS
                                    )}
                                >
                                    <ReorderHandle
                                        group={GROUP}
                                        id={rule.id}
                                        label={t("rules.row.move", { name: rule.name })}
                                        onDrop={(onto) => move(rule.id, onto)}
                                        onMove={(by) => {
                                            const onto = page.rules[index + (by > 0 ? 1 : -1)];
                                            if (onto) move(rule.id, onto.id);
                                        }}
                                    >
                                        <span className="w-5 text-center text-[0.6875rem] tabular-nums text-foreground-subtle">
                                            {index + 1}
                                        </span>
                                    </ReorderHandle>
                                    <div className="flex min-w-0 flex-1 basis-40 flex-col gap-1">
                                        <span
                                            className="truncate text-[0.8125rem] font-medium"
                                            title={rule.name}
                                        >
                                            {rule.name}
                                        </span>
                                        {rule.unreadable ? (
                                            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                                                <Badge variant="danger">
                                                    {t("rules.unreadable.badge")}
                                                </Badge>
                                                <span className="min-w-0 text-[0.6875rem] text-danger">
                                                    {t(
                                                        rule.mode === "off"
                                                            ? "rules.unreadable.off"
                                                            : "rules.unreadable.stopping"
                                                    )}
                                                </span>
                                            </span>
                                        ) : (
                                            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                                                <Badge
                                                    variant={
                                                        rule.definition.action === "block"
                                                            ? "danger"
                                                            : "neutral"
                                                    }
                                                >
                                                    {t(`rules.actions.${rule.definition.action}`)}
                                                </Badge>
                                                <span className="min-w-0 text-[0.6875rem] text-foreground-subtle">
                                                    {[
                                                        rule.definition.phases
                                                            .map((phase) =>
                                                                t(`rules.phases.${phase}`)
                                                            )
                                                            .join(", "),
                                                        page.counts[rule.id]
                                                            ? t("rules.row.matches", {
                                                                  count: page.counts[rule.id]!
                                                              })
                                                            : ""
                                                    ]
                                                        .filter(Boolean)
                                                        .join(" · ")}
                                                </span>
                                            </span>
                                        )}
                                    </div>
                                    <div className="ms-auto flex items-center gap-1">
                                        {rule.unreadable ? null : (
                                            <Select
                                                className="w-36"
                                                value={rule.mode}
                                                disabled={readOnly}
                                                aria-label={t("rules.row.mode", {
                                                    name: rule.name
                                                })}
                                                onValueChange={(mode) =>
                                                    setMode(rule, mode as Mode)
                                                }
                                                options={(["on", "monitor", "off"] as const).map(
                                                    (value) => ({
                                                        value,
                                                        label: t(`rules.modes.${value}`)
                                                    })
                                                )}
                                            />
                                        )}
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            disabled={readOnly}
                                            aria-label={t("rules.row.edit", { name: rule.name })}
                                            title={t("rules.row.edit", { name: rule.name })}
                                            onClick={() =>
                                                setEditing({
                                                    initial: rule.unreadable
                                                        ? rewriteOf(rule)
                                                        : inputOf(rule),
                                                    existing: { id: rule.id, version: rule.version }
                                                })
                                            }
                                        >
                                            <Pencil className="size-4" />
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            aria-label={t("rules.row.history", { name: rule.name })}
                                            title={t("rules.row.history", { name: rule.name })}
                                            onClick={() => openHistory(rule)}
                                        >
                                            <History className="size-4" />
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            disabled={readOnly}
                                            aria-label={t("rules.row.delete", { name: rule.name })}
                                            title={t("rules.row.delete", { name: rule.name })}
                                            onClick={() => setDeleting(rule)}
                                        >
                                            <Trash2 className="size-4" />
                                        </Button>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    )}
                    {page.deleted.length ? (
                        <details className="min-w-0 text-[0.8125rem]">
                            <summary className="cursor-pointer text-muted-foreground">
                                {t("rules.deleted.title")}
                            </summary>
                            <ul className="mt-2 flex flex-col gap-1">
                                {page.deleted.map((entry) => (
                                    <li
                                        key={entry.id}
                                        className="flex min-w-0 items-center justify-between gap-2"
                                    >
                                        <span className="truncate" title={entry.name}>
                                            {entry.name}
                                        </span>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            disabled={readOnly}
                                            onClick={() =>
                                                void after(
                                                    actions.restoreRuleAction(
                                                        scope,
                                                        entry.id,
                                                        entry.version
                                                    )
                                                )
                                            }
                                        >
                                            {t("rules.deleted.restore")}
                                        </Button>
                                    </li>
                                ))}
                            </ul>
                        </details>
                    ) : null}
                    <section className="flex min-w-0 flex-col gap-2">
                        <h2 className="text-[0.8125rem] font-medium">{t("rules.try.title")}</h2>
                        <p className="text-[0.6875rem] text-foreground-subtle">
                            {t("rules.try.intro")}
                        </p>
                        <RuleTry key={chosen} scope={scope} />
                    </section>
                </>
            ) : null}
            {editing ? (
                <RuleEditor
                    scope={scope}
                    initial={editing.initial}
                    existing={editing.existing}
                    onClose={() => setEditing(null)}
                    onSaved={() => {
                        setEditing(null);
                        setError(null);
                        void load();
                    }}
                />
            ) : null}
            {deleting ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => !open && setDeleting(null)}
                    name={deleting.name}
                    kind={t("rules.delete.kind")}
                    title={t("rules.delete.title")}
                    note={t("rules.delete.note")}
                    requireTyping={false}
                    pending={deletePending}
                    onConfirm={async () => {
                        setDeletePending(true);
                        await after(actions.deleteRuleAction(scope, deleting.id));
                        setDeletePending(false);
                        setDeleting(null);
                    }}
                />
            ) : null}
            {history ? (
                <Dialog open onOpenChange={(open) => !open && setHistory(null)}>
                    <DialogContent>
                        <DialogHeader>
                            <DialogTitle>
                                {t("rules.history.title", { name: history.name })}
                            </DialogTitle>
                            <DialogDescription>{t("rules.history.description")}</DialogDescription>
                        </DialogHeader>
                        {versions === null ? <Skeleton className="h-24 w-full" /> : null}
                        <ul className="flex min-w-0 flex-col divide-y divide-border">
                            {versions?.map((entry) => (
                                <li
                                    key={entry.version}
                                    className="flex min-w-0 items-center justify-between gap-2 py-2 text-[0.8125rem]"
                                >
                                    <span className="min-w-0">
                                        <span className="block truncate" title={entry.name}>
                                            {t(`rules.history.${entry.change}` as never)} ·{" "}
                                            {entry.name} · {t(`rules.modes.${entry.mode}` as never)}
                                        </span>
                                        <span className="block truncate text-[0.6875rem] text-foreground-subtle">
                                            {entry.changedBy || t("rules.history.someone")} ·{" "}
                                            {display.dateTime(entry.changedAt)}
                                        </span>
                                    </span>
                                    {entry.version === history.version ? (
                                        <Badge>{t("rules.history.current")}</Badge>
                                    ) : (
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={readOnly || entry.change === "delete"}
                                            onClick={() => {
                                                setHistory(null);
                                                void after(
                                                    actions.restoreRuleAction(
                                                        scope,
                                                        history.id,
                                                        entry.version
                                                    )
                                                );
                                            }}
                                        >
                                            {t("rules.history.use")}
                                        </Button>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </DialogContent>
                </Dialog>
            ) : null}
        </div>
    );
}
