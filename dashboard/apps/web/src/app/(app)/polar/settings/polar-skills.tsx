"use client";

/**
 * Skills on Polar's settings: the person's own skills, each with its switch,
 * edit and delete, and the built-in catalog to try or add from. Try opens a
 * temporary chat with the skill attached and nothing saved; a draft from the
 * editor travels there through this tab's session storage and is checked by
 * the server again on every turn.
 *
 * Every change is optimistic and put back when the server refuses it.
 */

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Download, Eye, FlaskConical, Pencil, Plus, Trash2, Upload } from "lucide-react";
import {
    Badge,
    Button,
    Card,
    CardBody,
    cn,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    settingType,
    Switch
} from "@polaris/ui";
import { MarkdownDocumentField } from "@/components/rich-text/markdown-document-field";
import { SKILL_CATALOG, catalogSkill } from "@/lib/polar/skills/catalog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    SKILL_DESCRIPTION_MAX,
    SKILL_INSTRUCTIONS_MAX,
    SKILL_NAME_MAX,
    DIRECTORY_SOURCE,
    TRIAL_SKILL_KEY,
    skillFieldError,
    skillInputSchema,
    type SkillInput,
    type SkillView,
    type TrialSkill
} from "@/lib/polar/skills/shared";
import { skillKey } from "@/lib/polar/skills/overrides";
import type { OverrideSummary } from "@/lib/polar/skills/override-store";
import { setBuiltinSkillEnabledAction } from "./skill-override-actions";
import { EditedBadges, SkillDetailDialog, type SkillTarget } from "./skill-detail-dialog";
import {
    deleteSkillAction,
    importSkillsAction,
    saveSkillAction,
    setSkillEnabledAction
} from "./skills-actions";
import {
    SkillDirectory,
    SkillImportDialog,
    downloadSkill,
    downloadSkills,
    type ImportReview,
    type SkillDraft
} from "./polar-skill-import";

/** A list this long is easier to search than to scroll. */
const SEARCH_FROM = 6;

/** Opens a temporary chat that tries `trial`. */
export function trySkillHref(trial: TrialSkill): string {
    if ("catalog" in trial) return `/polar?new=1&skill=${encodeURIComponent(trial.catalog)}`;
    try {
        window.sessionStorage.setItem(TRIAL_SKILL_KEY, JSON.stringify(trial.draft));
    } catch {
        // No storage: the chat opens without the draft and says nothing is tried.
    }
    return "/polar?new=1&skill=draft";
}

export function PolarSkills({
    initial,
    summaries: initialSummaries,
    readOnly
}: {
    initial: SkillView[];
    /** Built-in skills by key: edited, outdated, switched on. */
    summaries: Record<string, OverrideSummary>;
    readOnly: boolean;
}) {
    const t = useTranslations("polar");
    const router = useRouter();
    const [rows, setRows] = useState(initial);
    const [query, setQuery] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [editing, setEditing] = useState<Editing>(null);
    const [importing, setImporting] = useState<{ review: ImportReview | null } | null>(null);
    const [removing, setRemoving] = useState<SkillView | null>(null);
    const [summaries, setSummaries] = useState(initialSummaries);
    const [detail, setDetail] = useState<SkillTarget>(null);

    const wanted = rows.length > SEARCH_FROM ? query.trim().toLowerCase() : "";
    const shown = rows.filter(
        (row) =>
            row.name.includes(wanted) || row.description.toLowerCase().includes(wanted)
    );
    const held = new Set(rows.map((row) => row.source));
    const heldNames = new Set(rows.map((row) => row.name));

    function addViews(views: SkillView[]) {
        setError(null);
        setRows((current) => [
            ...current.filter((row) => !views.some((view) => view.id === row.id)),
            ...views
        ]);
    }

    async function toggle(row: SkillView, enabled: boolean) {
        setError(null);
        setRows((current) => current.map((entry) => (entry.id === row.id ? { ...entry, enabled } : entry)));
        const answer = await setSkillEnabledAction({ id: row.id, enabled });
        if (!answer.ok) {
            setRows((current) => current.map((entry) => (entry.id === row.id ? row : entry)));
            setError(answer.error);
        }
    }

    async function remove(row: SkillView) {
        setError(null);
        setRemoving(null);
        setRows((current) => current.filter((entry) => entry.id !== row.id));
        const answer = await deleteSkillAction({ id: row.id });
        if (!answer.ok) {
            setRows((current) => [...current, row]);
            setError(answer.error);
        }
    }

    function setSummary(key: string, next: OverrideSummary) {
        setSummaries((current) => ({ ...current, [key]: next }));
    }

    async function toggleBuiltin(key: string, enabled: boolean) {
        setError(null);
        const before = summaries[key];
        const fallback: OverrideSummary = { edited: null, upstreamChanged: false, enabled: false };
        setSummary(key, { ...(before ?? fallback), enabled });
        const answer = await setBuiltinSkillEnabledAction({ skill: key, enabled });
        if (!answer.ok) {
            setSummary(key, before ?? fallback);
            setError(answer.error);
        }
    }

    return (
        <section className="flex flex-col gap-6">
            <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 basis-64">
                        <h2 className="text-sm font-semibold">{t("settings.skills.title")}</h2>
                        <p className={cn(settingType.body, "text-muted-foreground")}>{t("settings.skills.intro")}</p>
                    </div>
                    <div className="flex shrink-0 flex-wrap justify-end gap-2">
                        {rows.length > 0 ? (
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => downloadSkills(rows)}
                            >
                                <Download className="h-3.5 w-3.5 shrink-0" />
                                {t("settings.skills.export")}
                            </Button>
                        ) : null}
                        {!readOnly ? (
                            <>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => setImporting({ review: null })}
                                >
                                    <Upload className="h-3.5 w-3.5 shrink-0" />
                                    {t("settings.skills.import")}
                                </Button>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setEditing("new")}
                                >
                                    <Plus className="h-3.5 w-3.5 shrink-0" />
                                    {t("settings.skills.create")}
                                </Button>
                            </>
                        ) : null}
                    </div>
                </div>
                {error ? (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                ) : null}
                {/* Searching for a skill comes first: it is what most visits are for. */}
                <SkillDirectory
                    held={{ names: heldNames, sources: held }}
                    readOnly={readOnly}
                    onReview={(review) => setImporting({ review })}
                    onTry={(draft) => router.push(trySkillHref({ draft }))}
                />
                <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {t("settings.skills.mine")}
                </h3>
                {rows.length === 0 ? (
                    <p className={cn(settingType.body, "text-muted-foreground")}>{t("settings.skills.empty")}</p>
                ) : null}
                {rows.length > SEARCH_FROM ? (
                    <Input
                        type="search"
                        value={query}
                        aria-label={t("settings.skills.search")}
                        placeholder={t("settings.skills.search")}
                        onChange={(event) => setQuery(event.target.value)}
                    />
                ) : null}
                {rows.length > 0 && shown.length === 0 ? (
                    <p className={cn(settingType.body, "text-muted-foreground")}>{t("settings.skills.noMatch")}</p>
                ) : null}
                {shown.length > 0 ? (
                    <Card>
                        <CardBody className="flex flex-col divide-y divide-border p-0">
                            {shown.map((row) => (
                                <div key={row.id} className="flex items-center gap-3 px-4 py-3">
                                    <div className="min-w-0 flex-1">
                                        <p className={cn(settingType.body, "flex min-w-0 items-center gap-2 font-medium")}>
                                            <span className="truncate font-mono" title={row.name}>
                                                {row.name}
                                            </span>
                                            {catalogSkill(row.source) ? (
                                                <Badge variant="neutral" className="shrink-0">
                                                    {t("settings.skills.fromCatalog")}
                                                </Badge>
                                            ) : row.source.startsWith(DIRECTORY_SOURCE) ? (
                                                <Badge variant="neutral" className="shrink-0">
                                                    skills.sh
                                                </Badge>
                                            ) : null}
                                        </p>
                                        <p
                                            className={cn(settingType.hint, "line-clamp-2")}
                                            title={row.description}
                                        >
                                            {row.description}
                                        </p>
                                    </div>
                                    <Button
                                        type="button"
                                        size="icon-sm"
                                        variant="ghost"
                                        aria-label={t("settings.skills.upstream.open")}
                                        title={t("settings.skills.upstream.open")}
                                        onClick={() => setDetail({ kind: "own", skill: row })}
                                    >
                                        <Eye className="size-4 shrink-0" />
                                    </Button>
                                    <Button
                                        type="button"
                                        size="icon-sm"
                                        variant="ghost"
                                        aria-label={t("settings.skills.download")}
                                        title={t("settings.skills.download")}
                                        onClick={() => downloadSkill(row)}
                                    >
                                        <Download className="size-4 shrink-0" />
                                    </Button>
                                    {!readOnly ? (
                                        <>
                                            <Button
                                                type="button"
                                                size="icon-sm"
                                                variant="ghost"
                                                aria-label={t("settings.skills.edit")}
                                                title={t("settings.skills.edit")}
                                                onClick={() => setEditing(row)}
                                            >
                                                <Pencil className="size-4 shrink-0" />
                                            </Button>
                                            <Button
                                                type="button"
                                                size="icon-sm"
                                                variant="ghost"
                                                aria-label={t("settings.skills.delete")}
                                                title={t("settings.skills.delete")}
                                                onClick={() => setRemoving(row)}
                                            >
                                                <Trash2 className="size-4 shrink-0" />
                                            </Button>
                                        </>
                                    ) : null}
                                    <Switch
                                        checked={row.enabled}
                                        disabled={readOnly}
                                        aria-label={t("settings.skills.use")}
                                        onChange={(enabled) => void toggle(row, enabled)}
                                    />
                                </div>
                            ))}
                        </CardBody>
                    </Card>
                ) : null}
            </div>

            <div className="flex flex-col gap-3">
                <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {t("settings.skills.catalogTitle")}
                </h3>
                <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {SKILL_CATALOG.map((skill) => {
                        const added = held.has(skill.id) || heldNames.has(skill.name);
                        const key = skillKey("builtin", skill.id);
                        const summary = summaries[key];
                        return (
                            <li key={skill.id} className="min-w-0">
                                <Card className="h-full">
                                    <CardBody className="flex h-full flex-col gap-3">
                                        <div className="min-w-0 flex-1">
                                            <div className="flex min-w-0 items-start gap-2">
                                                <p
                                                    className={cn(settingType.body, "min-w-0 flex-1 truncate font-medium")}
                                                    title={t(`settings.skills.catalog.${skill.id}.title` as never)}
                                                >
                                                    {t(`settings.skills.catalog.${skill.id}.title` as never)}
                                                </p>
                                                <Switch
                                                    checked={summary?.enabled === true}
                                                    disabled={readOnly}
                                                    aria-label={t("settings.skills.use")}
                                                    onChange={(enabled) => void toggleBuiltin(key, enabled)}
                                                />
                                            </div>
                                            <p className={settingType.hint}>
                                                {t(`settings.skills.catalog.${skill.id}.description` as never)}
                                            </p>
                                        </div>
                                        <div className="flex flex-wrap items-center gap-2">
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="outline"
                                                onClick={() =>
                                                    router.push(trySkillHref({ catalog: skill.id }))
                                                }
                                            >
                                                <FlaskConical className="h-3.5 w-3.5 shrink-0" />
                                                {t("settings.skills.try")}
                                            </Button>
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="ghost"
                                                onClick={() => setDetail({ kind: "upstream", key })}
                                            >
                                                {readOnly ? (
                                                    <Eye className="h-3.5 w-3.5 shrink-0" />
                                                ) : (
                                                    <Pencil className="h-3.5 w-3.5 shrink-0" />
                                                )}
                                                {readOnly
                                                    ? t("settings.skills.upstream.open")
                                                    : t("settings.skills.upstream.openEdit")}
                                            </Button>
                                            <EditedBadges summary={summary} />
                                            {added ? (
                                                <Badge variant="neutral" title={t("settings.skills.upstream.copyHint")}>
                                                    {t("settings.skills.added")}
                                                </Badge>
                                            ) : null}
                                        </div>
                                    </CardBody>
                                </Card>
                            </li>
                        );
                    })}
                </ul>
            </div>

            <SkillDetailDialog
                target={detail}
                readOnly={readOnly}
                onClose={() => setDetail(null)}
                onChanged={setSummary}
            />
            <SkillImportDialog
                open={importing !== null}
                review={importing?.review ?? null}
                onClose={() => setImporting(null)}
                onAdded={addViews}
                onFix={(draft) => {
                    setImporting(null);
                    setEditing(draft);
                }}
            />
            <SkillEditor
                editing={editing}
                onClose={() => setEditing(null)}
                onTry={(draft) => router.push(trySkillHref({ draft }))}
                onSaved={(view) => {
                    setError(null);
                    setRows((current) =>
                        current.some((row) => row.id === view.id)
                            ? current.map((row) => (row.id === view.id ? view : row))
                            : [...current, view]
                    );
                    setEditing(null);
                }}
            />
            <ConfirmDeleteDialog
                open={removing !== null}
                onOpenChange={(next) => !next && setRemoving(null)}
                name={removing?.name ?? ""}
                kind={t("settings.skills.kind")}
                description={t("settings.skills.removeHint")}
                onConfirm={() => removing && void remove(removing)}
            />
        </section>
    );
}

const EMPTY: SkillInput = { name: "", description: "", instructions: "" };

/** What the editor is open on: a saved skill, a new one, or an imported one to fix. */
type Editing = SkillView | "new" | SkillDraft | null;

const isDraft = (editing: Editing): editing is SkillDraft =>
    editing !== null && typeof editing === "object" && "draft" in editing;
const isSaved = (editing: Editing): editing is SkillView =>
    editing !== null && typeof editing === "object" && "id" in editing;

function SkillEditor({
    editing,
    onClose,
    onSaved,
    onTry
}: {
    editing: Editing;
    onClose: () => void;
    onSaved: (view: SkillView) => void;
    onTry: (draft: SkillInput) => void;
}) {
    const t = useTranslations("polar");
    const open = editing !== null;
    const [values, setValues] = useState<SkillInput>(EMPTY);
    const [loadedFor, setLoadedFor] = useState<Editing>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // The form starts from the skill it was opened for, once per opening.
    if (editing !== loadedFor) {
        setLoadedFor(editing);
        setError(null);
        setValues(
            isSaved(editing)
                ? {
                      name: editing.name,
                      description: editing.description,
                      instructions: editing.instructions
                  }
                : isDraft(editing)
                  ? { ...editing.draft }
                  : EMPTY
        );
    }

    const checked = skillInputSchema.safeParse(values);
    const unchanged =
        isSaved(editing) &&
        values.name === editing.name &&
        values.description === editing.description &&
        values.instructions === editing.instructions;
    const complete = checked.success && !unchanged;
    const fieldError = (field: keyof SkillInput) => {
        const code = skillFieldError(field, values[field]);
        return code ? t(`settings.skills.errors.${code}`) : null;
    };
    const set = (field: keyof SkillInput) => (value: string) =>
        setValues((current) => ({ ...current, [field]: value }));

    async function submit(event: FormEvent) {
        event.preventDefault();
        if (!complete || pending || !checked.success) return;
        setPending(true);
        setError(null);
        if (isDraft(editing)) {
            // An imported skill keeps where it came from.
            const added = await importSkillsAction({
                items: [{ skill: checked.data, directory: editing.directory }]
            });
            setPending(false);
            const first = added.ok ? added.value[0] : null;
            if (first?.ok) onSaved(first.value);
            else setError(first ? first.error : added.ok ? null : added.error);
            return;
        }
        const answer = await saveSkillAction({
            id: isSaved(editing) ? editing.id : null,
            skill: checked.data
        });
        setPending(false);
        if (answer.ok) onSaved(answer.value);
        else setError(answer.error);
    }

    const fields: {
        key: keyof SkillInput;
        label: string;
        hint: string;
        max: number;
        multiline: boolean;
    }[] = [
        {
            key: "name",
            label: t("settings.skills.editor.name"),
            hint: t("settings.skills.editor.nameHint"),
            max: SKILL_NAME_MAX,
            multiline: false
        },
        {
            key: "description",
            label: t("settings.skills.editor.description"),
            hint: t("settings.skills.editor.descriptionHint"),
            max: SKILL_DESCRIPTION_MAX,
            multiline: false
        },
        {
            key: "instructions",
            label: t("settings.skills.editor.instructions"),
            hint: t("settings.skills.editor.instructionsHint"),
            max: SKILL_INSTRUCTIONS_MAX,
            multiline: true
        }
    ];

    return (
        <Dialog open={open} onOpenChange={(next) => !next && !pending && onClose()}>
            <DialogContent className="sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>
                        {!isSaved(editing)
                            ? t("settings.skills.editor.titleNew")
                            : t("settings.skills.editor.titleEdit")}
                    </DialogTitle>
                    <DialogDescription>{t("settings.skills.editor.body")}</DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
                    {fields.map((field) => {
                        const problem = fieldError(field.key);
                        const id = `skill-${field.key}`;
                        return (
                            <div key={field.key} className={cn(settingType.body, "flex flex-col gap-1")}>
                                {field.multiline ? (
                                    <span>{field.label} *</span>
                                ) : (
                                    <label htmlFor={id}>{field.label} *</label>
                                )}
                                {field.multiline ? (
                                    <MarkdownDocumentField
                                        value={values[field.key]}
                                        ariaLabel={field.label}
                                        frontmatterLabel={t("settings.skills.editor.frontmatter")}
                                        invalid={Boolean(problem)}
                                        onChange={set(field.key)}
                                    />
                                ) : (
                                    <Input
                                        id={id}
                                        value={values[field.key]}
                                        maxLength={field.max}
                                        autoFocus={field.key === "name"}
                                        aria-invalid={problem ? true : undefined}
                                        onChange={(event) => set(field.key)(event.target.value)}
                                    />
                                )}
                                <span
                                    className={
                                        problem ? settingType.error : settingType.hint
                                    }
                                >
                                    {problem ?? field.hint}
                                </span>
                            </div>
                        );
                    })}
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : null}
                    <DialogFooter>
                        <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
                            {t("settings.skills.cancel")}
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            aria-disabled={!checked.success}
                            onClick={() => checked.success && onTry(checked.data)}
                        >
                            <FlaskConical className="h-3.5 w-3.5 shrink-0" />
                            {t("settings.skills.try")}
                        </Button>
                        <Button type="submit" aria-disabled={!complete || pending} disabled={pending}>
                            {t("settings.skills.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
