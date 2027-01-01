"use client";

/**
 * Repositories whose pipelines deploy this project with nothing stored: the job
 * shows the identity its CI signed for it and gets a key that ends by itself.
 */

import * as ui from "@polaris/ui";
import { useAppUrl } from "@/components/app-url";
import { CodeView } from "@/components/json-view";
import { SettingsCard } from "../project-settings";
import { workflowFor } from "@/lib/deploy/ci/workflow";
import type { CiRuleView } from "@/lib/deploy/ci/rules";
import { RowSkeletons } from "@/components/row-skeletons";
import { useCallback, useState, useTransition } from "react";
import { useLiveRead } from "@/components/use-live-resource";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { FileCode2, GitBranch, Loader2, Plus, Trash2 } from "lucide-react";
import { CI_HOME, ciRepository, ciRuleSchema, type CiProvider } from "@/lib/deploy/ci/rule";
import {
    addCiRuleAction,
    listCiRulesAction,
    removeCiRuleAction,
    type CiRulesView
} from "../ci-actions";

const { settingType, cn } = ui;

/** Brand names, which are not translated. */
const NAMES: Record<CiProvider, string> = { github: "GitHub Actions", gitlab: "GitLab CI" };

export function CiCard({ projectId }: { projectId: string }) {
    const t = useTranslations("deploySettings");
    const display = useDisplayFormat();
    const [error, setError] = useState<string | null>(null);
    const [adding, setAdding] = useState(false);
    const [showing, setShowing] = useState<CiRuleView | null>(null);
    const [removing, setRemoving] = useState<CiRuleView | null>(null);
    const load = useCallback(async () => {
        const result = await listCiRulesAction(projectId);
        if (!result.data) throw new Error(result.error);
        return result.data;
    }, [projectId]);
    const {
        data,
        error: loadError,
        replace,
        refresh
    } = useLiveRead({ load, cacheKey: `deploy.ci.${projectId}` });

    async function remove() {
        if (!removing || !data) return;
        const { id } = removing;
        setRemoving(null);
        setError(null);
        replace({ ...data, rules: data.rules.filter((rule) => rule.id !== id) });
        const result = await removeCiRuleAction({ projectId, id }).catch(() => ({
            error: t("ci.failed")
        }));
        if (result.error) setError(result.error);
        void refresh();
    }

    /** Where it may deploy from, in one line. */
    const reach = (rule: CiRuleView) =>
        [
            rule.base === CI_HOME[rule.provider] ? NAMES[rule.provider] : new URL(rule.base).host,
            rule.branch ? t("ci.onBranch", { branch: rule.branch }) : t("ci.anyBranch"),
            ...(rule.environment ? [t("ci.inEnvironment", { name: rule.environment })] : [])
        ].join(" · ");

    return (
        <SettingsCard title={t("ci.title")} description={t("ci.description")}>
            {(error || (loadError && !data)) && (
                <p className={settingType.error}>{error ?? t("ci.failed")}</p>
            )}
            {(data || !loadError) && (
                <div className="overflow-hidden rounded-md border border-border/60">
                    {!data ? (
                        <RowSkeletons count={1} />
                    ) : data.rules.length === 0 ? (
                        <div className="flex flex-col items-center gap-1 px-3 py-8 text-center">
                            <GitBranch className="size-5 text-muted-foreground" />
                            <p className={cn(settingType.body, "text-muted-foreground")}>
                                {t("ci.empty")}
                            </p>
                        </div>
                    ) : (
                        data.rules.map((rule) => (
                            <div
                                key={rule.id}
                                className="flex flex-wrap items-center justify-between gap-3 border-b border-border/40 px-3 py-2.5 last:border-0"
                            >
                                <div className="min-w-0 flex-[1_1_16rem]">
                                    <a
                                        href={`${rule.base}/${rule.repository}`}
                                        target="_blank"
                                        rel="noreferrer"
                                        title={rule.repository}
                                        className={cn(
                                            settingType.body,
                                            "block truncate font-medium hover:underline"
                                        )}
                                    >
                                        {rule.repository}
                                    </a>
                                    <p className={cn(settingType.hint, "break-words")}>
                                        {reach(rule)}
                                    </p>
                                    <p className={cn(settingType.hint, "break-words")}>
                                        {rule.lastUsedAt
                                            ? t("ci.lastUsed", {
                                                  date: display.dateTime(rule.lastUsedAt)
                                              })
                                            : t("ci.neverUsed")}
                                        {t("tokens.madeBy", { name: rule.madeBy })}
                                    </p>
                                </div>
                                <div className="ms-auto flex shrink-0 items-center gap-1">
                                    <ui.Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => setShowing(rule)}
                                    >
                                        <FileCode2 className="size-4" /> {t("ci.file")}
                                    </ui.Button>
                                    {data.canEdit && (
                                        <ui.Button
                                            variant="ghost"
                                            size="icon"
                                            onClick={() => setRemoving(rule)}
                                            aria-label={t("ci.removeNamed", {
                                                name: rule.repository
                                            })}
                                            title={t("ci.remove")}
                                        >
                                            <Trash2 className="size-4" />
                                        </ui.Button>
                                    )}
                                </div>
                            </div>
                        ))
                    )}
                </div>
            )}
            {data?.canEdit && (
                <div className="flex justify-end">
                    <ui.Button variant="secondary" size="sm" onClick={() => setAdding(true)}>
                        <Plus className="size-4" /> {t("ci.add")}
                    </ui.Button>
                </div>
            )}

            <TrustDialog
                projectId={projectId}
                open={adding}
                onClose={() => setAdding(false)}
                onAdded={(rule) => {
                    setAdding(false);
                    if (data) replace({ ...data, rules: [...data.rules, rule] });
                    setShowing(rule);
                    void refresh();
                }}
            />
            {data && (
                <FileDialog
                    projectId={projectId}
                    rule={showing}
                    data={data}
                    onClose={() => setShowing(null)}
                />
            )}
            <ui.ConfirmDeleteDialog
                open={removing !== null}
                onOpenChange={(open) => !open && setRemoving(null)}
                name={removing?.repository ?? ""}
                kind={t("ci.repository")}
                requireTyping={false}
                title={t("ci.removeTitle")}
                confirmLabel={t("ci.remove")}
                description={t("ci.removeDescription")}
                onConfirm={() => void remove()}
            />
        </SettingsCard>
    );
}

const EMPTY = { repository: "", address: "", branch: "", environment: "" };

function TrustDialog({
    projectId,
    open,
    onClose,
    onAdded
}: {
    projectId: string;
    open: boolean;
    onClose: () => void;
    onAdded: (rule: CiRuleView) => void;
}) {
    const t = useTranslations("deploySettings");
    const [provider, setProvider] = useState<CiProvider>("github");
    const [draft, setDraft] = useState(EMPTY);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    ui.useResetOnOpen(open, () => {
        setProvider("github");
        setDraft(EMPTY);
        setError(null);
    });
    const parsed = ciRuleSchema.safeParse({ projectId, provider, ...draft });
    const typed = draft.repository.trim();
    // Said once a whole name is there: half of one is unfinished, not wrong.
    const path = typed.replace(/^https?:\/{0,2}[^/]*\/?|^(?:www\.)?git(?:hub|lab)\.com\/?/i, "");
    const wrong = /\/[^/]/.test(path) && !parsed.success;
    const found = ciRepository(provider, typed, draft.address);

    function submit() {
        if (!parsed.success || pending) return;
        setError(null);
        startTransition(async () => {
            const result = await addCiRuleAction({ projectId, provider, ...draft }).catch(() => ({
                error: t("ci.failed"),
                rule: undefined
            }));
            if (result.rule) onAdded(result.rule);
            else setError(result.error ?? t("ci.failed"));
        });
    }

    const field = (
        name: keyof typeof EMPTY,
        label: string,
        placeholder: string,
        hint: string,
        required = false
    ) => (
        <label className="flex min-w-0 flex-col gap-1.5">
            <span className={cn(settingType.hint, "font-medium")}>
                {label}
                {required && <span aria-hidden="true"> *</span>}
            </span>
            <ui.Input
                value={draft[name]}
                autoFocus={required}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={(required && wrong) || undefined}
                placeholder={placeholder}
                onChange={(event) => {
                    const { value } = event.target;
                    setError(null);
                    setDraft((current) => ({ ...current, [name]: value }));
                    if (!required) return;
                    // A pasted address says which of the two it is.
                    if (/^(?:https?:\/\/|git@)?(?:www\.)?gitlab\.com[/:]/i.test(value.trim()))
                        setProvider("gitlab");
                    if (/^(?:https?:\/\/|git@)?(?:www\.)?github\.com[/:]/i.test(value.trim()))
                        setProvider("github");
                }}
            />
            <span className={required && wrong ? settingType.error : settingType.hint}>
                {required && wrong ? t("ci.repositoryWrong") : hint}
            </span>
        </label>
    );

    return (
        <ui.Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            <ui.DialogContent className="max-w-lg">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("ci.addTitle")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("ci.addDescription")}</ui.DialogDescription>
                </ui.DialogHeader>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        submit();
                    }}
                >
                    <div className="flex">
                        <ui.SegmentedControl
                            aria-label={t("ci.provider")}
                            size="sm"
                            value={provider}
                            onValueChange={(value) => setProvider(value as CiProvider)}
                            options={[
                                { value: "github", label: NAMES.github },
                                { value: "gitlab", label: NAMES.gitlab }
                            ]}
                        />
                    </div>
                    {field(
                        "repository",
                        t("ci.repository"),
                        "acme/shop",
                        found && found.base !== CI_HOME[provider]
                            ? t("ci.repositoryOn", { host: new URL(found.base).host })
                            : t("ci.repositoryHint"),
                        true
                    )}
                    {field("branch", t("ci.branch"), "main", t("ci.branchHint"))}
                    {field(
                        "environment",
                        t("ci.environment"),
                        "production",
                        t("ci.environmentHint")
                    )}
                    {field(
                        "address",
                        t("ci.address"),
                        new URL(CI_HOME[provider]).host,
                        t("ci.addressHint")
                    )}
                    {error && <p className={settingType.error}>{error}</p>}
                    <div className="flex flex-wrap justify-end gap-2">
                        <ui.Button type="button" variant="ghost" onClick={onClose}>
                            {t("tokens.cancel")}
                        </ui.Button>
                        <ui.Button type="submit" disabled={pending || !parsed.success}>
                            {pending && <Loader2 className="size-4 animate-spin" />} {t("ci.trust")}
                        </ui.Button>
                    </div>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

function FileDialog({
    projectId,
    rule,
    data,
    onClose
}: {
    projectId: string;
    rule: CiRuleView | null;
    data: CiRulesView;
    onClose: () => void;
}) {
    const t = useTranslations("deploySettings");
    const [ref, setRef] = useState<string | null>(null);
    const service = data.services.find((one) => one.ref === ref) ?? data.services[0];
    const appUrl = useAppUrl();
    const url = data.url ?? appUrl;
    const file = rule && service ? workflowFor(rule, { projectId, url, service }) : null;
    return (
        <ui.Dialog open={rule !== null} onOpenChange={(next) => !next && onClose()}>
            <ui.DialogContent className="w-[min(44rem,95vw)] max-w-[min(44rem,95vw)]">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("ci.fileTitle")}</ui.DialogTitle>
                    <ui.DialogDescription className="break-words">
                        {file ? t("ci.fileDescription", { file: file.file }) : t("ci.noServices")}
                    </ui.DialogDescription>
                </ui.DialogHeader>
                {file && service && (
                    <div className="flex min-w-0 flex-col gap-3">
                        <label className="flex min-w-0 flex-col gap-1.5">
                            <span className={cn(settingType.hint, "font-medium")}>
                                {t("ci.service")}
                            </span>
                            <ui.Select
                                value={service.ref}
                                onValueChange={setRef}
                                options={data.services.map((one) => ({
                                    value: one.ref,
                                    label: one.ref
                                }))}
                                aria-label={t("ci.service")}
                            />
                            <span className={settingType.hint}>
                                {service.uploaded ? t("ci.sendsFolder") : t("ci.asksDeploy")}
                            </span>
                        </label>
                        {!data.url && (
                            <p className={cn(settingType.body, "text-warning-ink")}>
                                {t("ci.notPublic")}
                            </p>
                        )}
                        <CodeView value={file.code} language="yaml" label={file.file} />
                    </div>
                )}
            </ui.DialogContent>
        </ui.Dialog>
    );
}
