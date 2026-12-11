"use client";

/**
 * Polar's hooks editor: the person's hooks in Claude Code's JSON shape, for
 * their account, a repository, or one of their Polar projects. Checked as it
 * is typed with the same reader the server saves with, and tried against a
 * sample event: which hooks match, how a command's answer would be read, and
 * a real call to the http hooks it matches.
 */

import * as actions from "./hooks-actions";
import { CodeEditor } from "@/components/json-view";
import * as schema from "@/lib/polar/user-hooks/schema";
import * as runner from "@/lib/polar/user-hooks/runner";
import * as outcome from "@/lib/polar/user-hooks/outcome";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { StoredHookSet } from "@/lib/polar/user-hooks/store";
import { useCallback, useMemo, useState, useTransition } from "react";
import { AsyncSelect, Button, Card, CardBody, cn, Input, Select, settingType, type AsyncLoad } from "@polaris/ui";

type ScopeKey = string;

const ACCOUNT: ScopeKey = "account";

function keyOf(set: { scope: string; target: string }): ScopeKey {
    return set.scope === "account" ? ACCOUNT : `${set.scope}:${set.target}`;
}

function refOf(key: ScopeKey): { scope: "account" } | { scope: "repository" | "project"; target: string } {
    if (key === ACCOUNT) return { scope: "account" };
    const [scope, ...rest] = key.split(":");
    return { scope: scope === "project" ? "project" : "repository", target: rest.join(":") };
}

const textOf = (hooks: schema.HooksConfig) => (schema.handlerCount(hooks) === 0 ? "" : JSON.stringify(hooks, null, 2));

const EXAMPLE = JSON.stringify(
    {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./scripts/check-command.sh", timeout: 30 }] }],
        PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: "npx prettier --check ." }] }]
    },
    null,
    2
);

/** Where Code reads a page of the person's connected repositories. */
const REPOS_ROUTE = "/api/polar/code/repos";

interface RepoEntry {
    id: string;
    name: string;
}

export function PolarHooks({
    initial,
    projects,
    readOnly
}: {
    initial: StoredHookSet[];
    projects: { id: string; name: string }[];
    readOnly: boolean;
}) {
    const t = useTranslations("polar");
    const [saved, setSaved] = useState<Record<ScopeKey, string>>(() =>
        Object.fromEntries(initial.map((set) => [keyOf(set), textOf(set.hooks)]))
    );
    const [drafts, setDrafts] = useState<Record<ScopeKey, string>>({});
    const [scope, setScope] = useState<ScopeKey>(ACCOUNT);
    const [extraRepos, setExtraRepos] = useState<string[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();

    const text = drafts[scope] ?? saved[scope] ?? "";
    const dirty = text !== (saved[scope] ?? "");
    const parsed = useMemo(() => schema.parseHooksText(text), [text]);
    const issues = "problem" in parsed && parsed.problem === "issues" ? parsed.issues : [];

    const repoKeys = [
        ...new Set([
            ...Object.keys(saved).filter((key) => key.startsWith("repository:")),
            ...extraRepos.map((name) => `repository:${name}`)
        ])
    ];
    const options = [
        { value: ACCOUNT, label: t("settings.hooks.scope.account") },
        ...projects.map((project) => ({
            value: `project:${project.id}`,
            label: t("settings.hooks.scope.project", { name: project.name })
        })),
        ...repoKeys.map((key) => ({ value: key, label: t("settings.hooks.scope.repository", { name: key.slice("repository:".length) }) }))
    ];

    const load = useCallback<AsyncLoad<RepoEntry>>(async ({ query, cursor }) => {
        const params = new URLSearchParams({ query, ...(cursor ? { cursor } : {}) });
        const response = await fetch(`${REPOS_ROUTE}?${params}`, { cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        const page = (await response.json()) as { items?: RepoEntry[]; next?: string | null } | null;
        return { items: page?.items ?? [], next: page?.next ?? null };
    }, []);

    const edit = (next: string) => {
        setError(null);
        setDrafts((before) => ({ ...before, [scope]: next }));
    };

    const save = () => {
        if (readOnly || !dirty || "problem" in parsed) return;
        const key = scope;
        const previous = saved[key] ?? "";
        // Optimistic: the saved text moves now, and goes back if the server refuses.
        setSaved((before) => ({ ...before, [key]: text }));
        startTransition(async () => {
            const result = await actions.saveHooks(refOf(key), text);
            if (!result.ok) {
                setSaved((before) => ({ ...before, [key]: previous }));
                setError(result.error);
                return;
            }
            const stored = result.value ? textOf(result.value.hooks) : "";
            setSaved((before) => ({ ...before, [key]: stored }));
            setDrafts((before) => {
                const { [key]: _dropped, ...rest } = before;
                return rest;
            });
        });
    };

    const parseError =
        "problem" in parsed
            ? parsed.problem === "issues"
                ? t("settings.hooks.errors.issues")
                : t(`settings.hooks.errors.${parsed.problem}`)
            : null;

    return (
        <section className="flex min-w-0 flex-col gap-4">
            <div className="min-w-0">
                <h2 className="text-sm font-medium text-foreground">{t("settings.hooks.title")}</h2>
                <p className={settingType.hint}>{t("settings.hooks.intro")}</p>
                <p className={settingType.hint}>{t("settings.hooks.where")}</p>
            </div>
            <div className="flex min-w-0 flex-wrap items-end gap-2">
                <label className={cn(settingType.body, "flex min-w-0 flex-1 basis-56 flex-col gap-1.5")}>
                    <span className="font-medium">{t("settings.hooks.scope.label")}</span>
                    <Select value={scope} options={options} onValueChange={(value) => setScope(value)} />
                </label>
                <AsyncSelect<RepoEntry>
                    value={null}
                    onValueChange={(_, item) => {
                        if (!item) return;
                        const name = item.name.toLowerCase();
                        setExtraRepos((before) => (before.includes(name) ? before : [...before, name]));
                        setScope(`repository:${name}`);
                    }}
                    load={load}
                    cacheKey="polar-hooks-repos"
                    itemValue={(item) => item.id}
                    itemLabel={(item) => item.name}
                    placeholder={t("settings.hooks.scope.addRepo")}
                    searchPlaceholder={t("settings.hooks.scope.repoSearch")}
                    emptyText={t("settings.hooks.scope.repoNone")}
                    aria-label={t("settings.hooks.scope.addRepo")}
                    className="h-9 min-w-0 flex-1 basis-48"
                />
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
                <div className="flex min-w-0 items-center justify-between gap-2">
                    <label htmlFor="polar-hooks-json" className={cn(settingType.body, "min-w-0 truncate font-medium")}>
                        {t("settings.hooks.json")}
                    </label>
                    {!readOnly && !text.trim() ? (
                        <Button type="button" size="sm" variant="ghost" className="shrink-0" onClick={() => edit(EXAMPLE)}>
                            {t("settings.hooks.example")}
                        </Button>
                    ) : null}
                </div>
                <CodeEditor
                    id="polar-hooks-json"
                    language="json"
                    value={text}
                    onChange={edit}
                    disabled={readOnly}
                    invalid={parseError !== null}
                    maxLength={schema.CONFIG_BYTES_MOST}
                    placeholder={'{ "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "..." }] }] }'}
                    className="max-h-96 min-h-40"
                />
                {parseError ? <p className={settingType.error}>{parseError}</p> : null}
                {issues.length > 0 ? (
                    <ul className={cn(settingType.error, "flex min-w-0 flex-col gap-0.5")}>
                        {issues.slice(0, 20).map((issue) => (
                            <li key={`${issue.path}-${issue.problem}`} className="min-w-0 break-words">
                                <code>{issue.path}</code>: {t(`settings.hooks.issue.${issue.problem}`)}
                            </li>
                        ))}
                    </ul>
                ) : null}
                {error ? <p className={settingType.error}>{error}</p> : null}
                {!readOnly ? (
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-disabled={!dirty || pending}
                            onClick={() =>
                                dirty &&
                                setDrafts((before) => {
                                    const { [scope]: _dropped, ...rest } = before;
                                    return rest;
                                })
                            }
                        >
                            {t("settings.hooks.discard")}
                        </Button>
                        <Button type="button" size="sm" aria-disabled={!dirty || pending || parseError !== null} onClick={save}>
                            {t("settings.hooks.save")}
                        </Button>
                    </div>
                ) : null}
            </div>
            <HookTest config={"hooks" in parsed ? parsed.hooks : null} text={text} />
        </section>
    );
}

/** A sample event against the hooks being edited. */
function HookTest({ config, text }: { config: schema.HooksConfig | null; text: string }) {
    const t = useTranslations("polar");
    const [event, setEvent] = useState<schema.HookEvent>("PreToolUse");
    const [value, setValue] = useState("Bash");
    const [code, setCode] = useState("0");
    const [stdout, setStdout] = useState("");
    const [stderr, setStderr] = useState("");
    const [http, setHttp] = useState<outcome.HookOutcome | string | null>(null);
    const [pending, startTransition] = useTransition();
    const field = schema.MATCHER_FIELD[event];
    const input: runner.HookInput = useMemo(
        () => ({ hook_event_name: event, ...(field ? { [field]: value } : {}) }),
        [event, field, value]
    );
    const matched = config ? runner.matchingHandlers([{ label: "", config }], event, input) : [];
    const exit = Number.parseInt(code, 10);
    const reading =
        Number.isInteger(exit) && matched.some((entry) => entry.handler.type === "command")
            ? outcome.combineResults([
                  {
                      label: "",
                      result: outcome.readCommandRun(event, { code: exit, stdout, stderr, timedOut: false }, 60)
                  }
              ])
            : null;
    const hasHttp = matched.some((entry) => entry.handler.type === "http");

    const runHttp = () => {
        if (!hasHttp || pending) return;
        startTransition(async () => {
            const result = await actions.testHttpHooks(text, { event, input: field ? { [field]: value } : {} });
            setHttp(result.ok ? result.value : result.error);
        });
    };

    return (
        <Card>
            <CardBody className="flex min-w-0 flex-col gap-3">
                <div className="min-w-0">
                    <h3 className="text-sm font-medium text-foreground">{t("settings.hooks.test.title")}</h3>
                    <p className={settingType.hint}>{t("settings.hooks.test.intro")}</p>
                </div>
                <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                    <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                        <span className="font-medium">{t("settings.hooks.test.event")}</span>
                        <Select
                            value={event}
                            options={schema.HOOK_EVENTS.map((name) => ({ value: name, label: name }))}
                            onValueChange={(next) => {
                                setEvent(next as schema.HookEvent);
                                setHttp(null);
                            }}
                        />
                    </label>
                    {field ? (
                        <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                            <span className="font-medium">{t("settings.hooks.test.value", { field })}</span>
                            <Input value={value} onChange={(change) => setValue(change.target.value)} />
                        </label>
                    ) : null}
                </div>
                <div className="min-w-0">
                    <p className={cn(settingType.body, "font-medium")}>{t("settings.hooks.test.matched", { count: matched.length })}</p>
                    {matched.length === 0 ? (
                        <p className={settingType.hint}>{t("settings.hooks.test.none")}</p>
                    ) : (
                        <ul className="flex min-w-0 flex-col gap-1">
                            {matched.map(({ handler }, index) => (
                                <li key={index} className={cn(settingType.hint, "min-w-0 truncate")} title={runner.handlerLabel(handler)}>
                                    {t(`settings.hooks.test.runs.${handler.type}`)}: {runner.handlerLabel(handler)}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
                {matched.some((entry) => entry.handler.type === "command") ? (
                    <div className="flex min-w-0 flex-col gap-2">
                        <p className={cn(settingType.body, "font-medium")}>{t("settings.hooks.test.sample")}</p>
                        <div className="grid min-w-0 gap-3 sm:grid-cols-3">
                            <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                                <span>{t("settings.hooks.test.exitCode")}</span>
                                <Input inputMode="numeric" value={code} onChange={(change) => setCode(change.target.value)} />
                            </label>
                            <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5 sm:col-span-2")}>
                                <span>{t("settings.hooks.test.stderr")}</span>
                                <Input value={stderr} onChange={(change) => setStderr(change.target.value)} />
                            </label>
                        </div>
                        <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                            <span>{t("settings.hooks.test.stdout")}</span>
                            <CodeEditor language="json" value={stdout} onChange={setStdout} label={t("settings.hooks.test.stdout")} className="max-h-40" />
                        </label>
                        {reading ? <Reading outcome={reading} /> : null}
                    </div>
                ) : null}
                {hasHttp ? (
                    <div className="flex min-w-0 flex-col gap-2">
                        <div>
                            <Button type="button" size="sm" variant="outline" aria-disabled={pending} onClick={runHttp}>
                                {t("settings.hooks.test.runHttp")}
                            </Button>
                        </div>
                        {typeof http === "string" ? <p className={settingType.error}>{http}</p> : http ? <Reading outcome={http} /> : null}
                    </div>
                ) : null}
            </CardBody>
        </Card>
    );
}

/** How Polar reads what the hooks said. */
function Reading({ outcome: read }: { outcome: outcome.HookOutcome }) {
    const t = useTranslations("polar");
    const verdict = read.blocked !== null || read.decision === "deny"
        ? t("settings.hooks.test.blocked", { reason: read.decisionReason || read.blocked || "-" })
        : read.decision
          ? t(`settings.hooks.test.decision.${read.decision}`)
          : t("settings.hooks.test.goesAhead");
    return (
        <div className={cn(settingType.body, "flex min-w-0 flex-col gap-1 rounded-md border border-border p-2")}>
            <p className="min-w-0 break-words font-medium">{verdict}</p>
            {read.updatedInput ? <p className={settingType.hint}>{t("settings.hooks.test.changedInput")}</p> : null}
            {read.context.map((line, index) => (
                <p key={`c${index}`} className={cn(settingType.hint, "min-w-0 break-words")}>
                    {t("settings.hooks.test.context", { text: line })}
                </p>
            ))}
            {read.notices.map((line, index) => (
                <p key={`n${index}`} className={cn(settingType.error, "min-w-0 break-words")}>
                    {t("settings.hooks.test.failed", { text: line.replace(/^\s+/, "") })}
                </p>
            ))}
        </div>
    );
}
