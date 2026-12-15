"use client";

/**
 * Drive limits: the reader's own usage against their storage, on Drive's
 * settings page, and the instance defaults and the overrides for a user,
 * group, role or organization, on the Drive app's administrator settings.
 */

import * as actions from "./limits-actions";
import { formatBytes } from "@polaris/core";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    AlreadyListed,
    LISTED_ROW_FOCUS,
    listedRowId,
    useRevealListed,
    useServerListed
} from "@/components/already-listed";
import { useEffect, useRef, useState, useTransition } from "react";
import {
    DEFAULT_DRIVE_LIMITS,
    DRIVE_LIMIT_KEYS,
    DRIVE_LIMIT_SCOPES,
    MAX_LIMIT_BYTES,
    driveLimitLayerSchema,
    type DriveLimitLayer,
    type DriveLimitScope
} from "@/lib/drive/limits";
import {
    Button,
    Card,
    cn,
    settingType,
    CardBody,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Input,
    ProgressBar,
    Select,
    SizeField
} from "@polaris/ui";

type Mode = "inherit" | "unlimited" | "limited";

const GIB = 1024 ** 3;

function modeOf(value: number | null | undefined): Mode {
    return value === undefined ? "inherit" : value === null ? "unlimited" : "limited";
}

/** One limit: inherit (where allowed), unlimited, or a size. */
function LimitField({
    label,
    value,
    inheritable,
    onChange
}: {
    label: string;
    value: number | null | undefined;
    inheritable: boolean;
    onChange: (value: number | null | undefined) => void;
}) {
    const t = useTranslations("drive");
    const mode = modeOf(value);
    const options = [
        ...(inheritable ? [{ value: "inherit", label: t("limits.modes.inherit") }] : []),
        { value: "unlimited", label: t("limits.modes.unlimited") },
        { value: "limited", label: t("limits.modes.limited") }
    ];
    return (
        <div className="flex flex-col gap-1.5">
            <span className={cn(settingType.body, "font-medium")}>{label}</span>
            <div className="flex flex-wrap items-center gap-2">
                <Select
                    value={mode}
                    onValueChange={(next) =>
                        onChange(
                            next === "inherit"
                                ? undefined
                                : next === "unlimited"
                                  ? null
                                  : (value ?? 10 * GIB)
                        )
                    }
                    options={options}
                    aria-label={label}
                />
                {mode === "limited" && typeof value === "number" ? (
                    <SizeField
                        value={value}
                        stored="B"
                        min={1}
                        max={MAX_LIMIT_BYTES}
                        onChange={onChange}
                        aria-label={label}
                    />
                ) : null}
            </div>
        </div>
    );
}

function describe(t: ReturnType<typeof useTranslations>, value: number | null | undefined): string {
    if (value === undefined) return t("limits.modes.inherit");
    if (value === null) return t("limits.modes.unlimited");
    return formatBytes(value);
}

/** The reader's own storage and caps. */
export function DriveUsage({ initial }: { initial: actions.MyDriveLimits }) {
    const t = useTranslations("drive");
    const { limits, usage } = initial;
    const share = limits.storageBytes ? Math.min(100, (usage / limits.storageBytes) * 100) : null;
    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className={cn(settingType.title, "font-medium")}>
                        {t("limits.usage.title")}
                    </span>
                    <span className={cn(settingType.body, "text-muted-foreground")}>
                        {limits.storageBytes === null
                            ? t("limits.usage.usedUnlimited", { used: formatBytes(usage) })
                            : t("limits.usage.used", {
                                  used: formatBytes(usage),
                                  total: formatBytes(limits.storageBytes)
                              })}
                    </span>
                </div>
                {share !== null ? (
                    <ProgressBar
                        value={share}
                        tone={share >= 95 ? "danger" : share >= 80 ? "warning" : "primary"}
                    />
                ) : null}
                <p className={settingType.hint}>
                    {t("limits.usage.perFile", { size: describe(t, limits.maxFileBytes) })}
                    {" - "}
                    {t("limits.usage.perTransfer", { size: describe(t, limits.transferBytes) })}
                </p>
            </CardBody>
        </Card>
    );
}

function issueText(t: ReturnType<typeof useTranslations>, code: string | undefined): string {
    return code?.startsWith("limits.") ? t(code as "limits.issues.number") : t("limits.saveFailed");
}

/** The instance defaults. */
function DefaultsCard({ initial }: { initial: DriveLimitLayer }) {
    const t = useTranslations("drive");
    const [saved, setSaved] = useState(initial);
    const [draft, setDraft] = useState(initial);
    const [error, setError] = useState<string | null>(null);
    const [pending, start] = useTransition();
    const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
    const save = () =>
        start(async () => {
            setError(null);
            const result = await actions
                .saveDriveDefaultsAction(draft)
                .catch(() => ({ error: undefined }));
            if ("error" in result && result.error !== undefined)
                setError(issueText(t, result.error));
            else if ("error" in result) setError(t("limits.saveFailed"));
            else setSaved(draft);
        });
    return (
        <Card>
            <CardBody className="flex flex-col gap-4">
                <div className="flex flex-col gap-1">
                    <span className={cn(settingType.title, "font-medium")}>
                        {t("limits.defaults.title")}
                    </span>
                    <span className={settingType.hint}>{t("limits.defaults.hint")}</span>
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    {DRIVE_LIMIT_KEYS.map((key) => (
                        <LimitField
                            key={key}
                            label={t(`limits.keys.${key}`)}
                            value={
                                draft[key] === undefined ? DEFAULT_DRIVE_LIMITS[key] : draft[key]
                            }
                            inheritable={false}
                            onChange={(value) =>
                                setDraft((current) => ({ ...current, [key]: value }))
                            }
                        />
                    ))}
                </div>
                {error ? <p className={settingType.error}>{error}</p> : null}
                <div className="flex flex-wrap justify-end">
                    <Button
                        size="sm"
                        disabled={!dirty || pending}
                        aria-disabled={!dirty || pending}
                        onClick={save}
                    >
                        {t("limits.save")}
                    </Button>
                </div>
            </CardBody>
        </Card>
    );
}

interface OverrideRow {
    readonly id: string;
    readonly scope: DriveLimitScope;
    readonly subjectId: string;
    readonly subjectName: string;
    readonly limits: DriveLimitLayer;
}

const LISTED_SCOPE = "drive-limit";

/** Add or change one override. */
function OverrideDialog({
    editing,
    onClose,
    onSaved,
    onShowListed,
    onCloseAutoFocus
}: {
    editing: OverrideRow | null;
    onClose: () => void;
    onSaved: () => void;
    onShowListed: (row: OverrideRow) => void;
    onCloseAutoFocus: (event: Event) => void;
}) {
    const t = useTranslations("drive");
    const [scope, setScope] = useState<DriveLimitScope>(editing?.scope ?? "user");
    const [subject, setSubject] = useState<{ id: string; name: string } | null>(
        editing ? { id: editing.subjectId, name: editing.subjectName } : null
    );
    const [query, setQuery] = useState("");
    const [found, setFound] = useState<{ id: string; name: string }[] | null>(null);
    const [layer, setLayer] = useState<DriveLimitLayer>(editing?.limits ?? {});
    const [error, setError] = useState<string | null>(null);
    const [pending, start] = useTransition();

    useEffect(() => {
        if (editing) return;
        let live = true;
        const timer = setTimeout(() => {
            void actions
                .searchDriveSubjectsAction(scope, query)
                .then((rows) => live && setFound(rows))
                .catch(() => live && setFound([]));
        }, 250);
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [scope, query, editing]);

    const listedRows = useRef(new Map<string, OverrideRow>());
    const listed = useServerListed(
        !editing && subject ? `${scope}:${subject.id}` : null,
        async () => {
            if (!subject) return null;
            const row = await actions.driveOverrideListedAction(scope, subject.id);
            if (!row) return null;
            listedRows.current.set(row.id, row);
            return { id: row.id, name: row.subjectName };
        }
    );
    const listedRow = listed ? listedRows.current.get(listed.id) : undefined;
    const valid =
        subject !== null && listed === null && driveLimitLayerSchema.safeParse(layer).success;
    const save = () =>
        start(async () => {
            if (!subject) return;
            setError(null);
            const result = await actions
                .saveDriveOverrideAction(
                    { scope, subjectId: subject.id, limits: layer },
                    editing === null
                )
                .catch(() => ({ error: "failed" }));
            if (result.error) setError(issueText(t, result.error));
            else onSaved();
        });

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-lg" onCloseAutoFocus={onCloseAutoFocus}>
                <DialogHeader>
                    <DialogTitle>
                        {editing ? t("limits.overrides.edit") : t("limits.overrides.add")}
                    </DialogTitle>
                    <DialogDescription>{t("limits.overrides.dialogHint")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-4">
                    {editing ? (
                        <p className={cn(settingType.body, "truncate")} title={editing.subjectName}>
                            {t(`limits.scopes.${editing.scope}`)}: {editing.subjectName}
                        </p>
                    ) : (
                        <>
                            <Select
                                value={scope}
                                onValueChange={(next) => {
                                    setScope(next as DriveLimitScope);
                                    setSubject(null);
                                    setFound(null);
                                }}
                                options={DRIVE_LIMIT_SCOPES.map((one) => ({
                                    value: one,
                                    label: t(`limits.scopes.${one}`)
                                }))}
                                aria-label={t("limits.overrides.scope")}
                            />
                            <Input
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                                placeholder={t("limits.overrides.search")}
                                aria-label={t("limits.overrides.search")}
                            />
                            <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto overscroll-contain">
                                {found === null ? (
                                    <li className={settingType.hint}>
                                        {t("limits.overrides.searching")}
                                    </li>
                                ) : found.length === 0 ? (
                                    <li className={settingType.hint}>
                                        {t("limits.overrides.noMatch")}
                                    </li>
                                ) : (
                                    found.map((one) => (
                                        <li key={one.id}>
                                            <button
                                                type="button"
                                                className={cn(
                                                    settingType.body,
                                                    "w-full truncate rounded-md px-2 py-1 text-start hover:bg-muted",
                                                    subject?.id === one.id && "bg-muted font-medium"
                                                )}
                                                title={one.name}
                                                onClick={() => setSubject(one)}
                                            >
                                                {one.name}
                                            </button>
                                        </li>
                                    ))
                                )}
                            </ul>
                            {listed && listedRow ? (
                                <AlreadyListed
                                    name={listed.name}
                                    onShow={() => onShowListed(listedRow)}
                                />
                            ) : null}
                        </>
                    )}
                    {DRIVE_LIMIT_KEYS.map((key) => (
                        <LimitField
                            key={key}
                            label={t(`limits.keys.${key}`)}
                            value={layer[key]}
                            inheritable
                            onChange={(value) =>
                                setLayer((current) => {
                                    const next = { ...current };
                                    if (value === undefined) delete next[key];
                                    else next[key] = value;
                                    return next;
                                })
                            }
                        />
                    ))}
                    {error ? <p className={settingType.error}>{error}</p> : null}
                </div>
                <DialogFooter>
                    <Button variant="secondary" onClick={onClose}>
                        {t("limits.cancel")}
                    </Button>
                    <Button
                        disabled={!valid || pending}
                        aria-disabled={!valid || pending}
                        onClick={save}
                    >
                        {t("limits.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** Every override, searched on the server, with add, edit and remove. */
function OverridesCard({ initial }: { initial: { rows: OverrideRow[]; next: string | null } }) {
    const t = useTranslations("drive");
    const [rows, setRows] = useState(initial.rows);
    const [next, setNext] = useState(initial.next);
    const [search, setSearch] = useState("");
    const [searched, setSearched] = useState("");
    const [editing, setEditing] = useState<OverrideRow | "new" | null>(null);
    const [removing, setRemoving] = useState<OverrideRow | null>(null);
    const [removeError, setRemoveError] = useState<string | null>(null);
    const [pending, start] = useTransition();
    const { reveal, onCloseAutoFocus } = useRevealListed();
    const asked = useRef("");

    const load = (query: string) => {
        asked.current = query;
        start(async () => {
            const page = await actions.listDriveOverridesAction(null, query).catch(() => null);
            if (!page || asked.current !== query) return;
            setRows(page.rows);
            setNext(page.next);
            setSearched(query);
        });
    };
    useEffect(() => {
        const query = search.trim();
        if (query === asked.current) return;
        const timer = setTimeout(() => load(query), 300);
        return () => clearTimeout(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [search]);
    const reload = () => load(asked.current);
    const more = () =>
        start(async () => {
            const query = asked.current;
            const page = await actions.listDriveOverridesAction(next, query).catch(() => null);
            if (!page || asked.current !== query) return;
            setRows((current) => [...current, ...page.rows]);
            setNext(page.next);
        });

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-col gap-1">
                        <span className={cn(settingType.title, "font-medium")}>
                            {t("limits.overrides.title")}
                        </span>
                        <span className={settingType.hint}>{t("limits.overrides.hint")}</span>
                    </div>
                    <Button size="sm" onClick={() => setEditing("new")}>
                        <Plus className="size-4" />
                        {t("limits.overrides.add")}
                    </Button>
                </div>
                <Input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder={t("limits.overrides.filter")}
                    aria-label={t("limits.overrides.filter")}
                />
                {removeError ? <p className={settingType.error}>{removeError}</p> : null}
                {rows.length === 0 ? (
                    <EmptyState
                        title={
                            searched ? t("limits.overrides.noMatch") : t("limits.overrides.empty")
                        }
                    />
                ) : (
                    <div className="overflow-x-auto">
                        <table className={cn(settingType.body, "w-full min-w-[36rem] text-start")}>
                            <thead className={cn(settingType.small, "text-muted-foreground")}>
                                <tr>
                                    <th className="py-1.5 pe-3 font-medium">
                                        {t("limits.overrides.subject")}
                                    </th>
                                    {DRIVE_LIMIT_KEYS.map((key) => (
                                        <th key={key} className="py-1.5 pe-3 font-medium">
                                            {t(`limits.keys.${key}`)}
                                        </th>
                                    ))}
                                    <th className="py-1.5" />
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((row) => (
                                    <tr
                                        key={row.id}
                                        id={listedRowId(LISTED_SCOPE, row.id)}
                                        tabIndex={-1}
                                        className={cn("border-t border-border", LISTED_ROW_FOCUS)}
                                    >
                                        <td className="max-w-[14rem] py-2 pe-3">
                                            <button
                                                type="button"
                                                className="block w-full truncate text-start hover:underline"
                                                title={row.subjectName}
                                                onClick={() => setEditing(row)}
                                            >
                                                {row.subjectName}
                                            </button>
                                            <span
                                                className={cn(
                                                    settingType.small,
                                                    "text-muted-foreground"
                                                )}
                                            >
                                                {t(`limits.scopes.${row.scope}`)}
                                            </span>
                                        </td>
                                        {DRIVE_LIMIT_KEYS.map((key) => (
                                            <td
                                                key={key}
                                                className="py-2 pe-3 text-muted-foreground"
                                            >
                                                {describe(t, row.limits[key])}
                                            </td>
                                        ))}
                                        <td className="py-2">
                                            <div className="flex flex-nowrap justify-end gap-1">
                                                <Button
                                                    size="sm"
                                                    variant="ghost"
                                                    aria-label={t("limits.overrides.edit")}
                                                    onClick={() => setEditing(row)}
                                                >
                                                    <Pencil className="size-4" />
                                                </Button>
                                                <Button
                                                    size="sm"
                                                    variant="ghost"
                                                    aria-label={t("limits.overrides.remove")}
                                                    onClick={() => setRemoving(row)}
                                                >
                                                    <Trash2 className="size-4" />
                                                </Button>
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                {next ? (
                    <Button size="sm" variant="secondary" disabled={pending} onClick={more}>
                        {t("limits.overrides.more")}
                    </Button>
                ) : null}
            </CardBody>
            {editing ? (
                <OverrideDialog
                    editing={editing === "new" ? null : editing}
                    onClose={() => setEditing(null)}
                    onSaved={() => {
                        setEditing(null);
                        reload();
                    }}
                    onShowListed={(row) => {
                        if (rows.some((one) => one.id === row.id)) {
                            reveal(listedRowId(LISTED_SCOPE, row.id));
                            setEditing(null);
                        } else setEditing(row);
                    }}
                    onCloseAutoFocus={onCloseAutoFocus}
                />
            ) : null}
            {removing ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => !open && setRemoving(null)}
                    name={removing.subjectName}
                    kind={t("limits.overrides.kind")}
                    pending={pending}
                    onConfirm={() =>
                        start(async () => {
                            const before = rows;
                            setRemoveError(null);
                            setRows((current) => current.filter((row) => row.id !== removing.id));
                            const result = await actions
                                .deleteDriveOverrideAction(removing.id)
                                .catch(() => ({ error: "failed" }));
                            if (result.error) {
                                setRows(before);
                                setRemoveError(
                                    t("limits.overrides.removeFailed", {
                                        name: removing.subjectName
                                    })
                                );
                            }
                            setRemoving(null);
                        })
                    }
                />
            ) : null}
        </Card>
    );
}

export function DriveLimitsAdmin({
    defaults,
    overrides
}: {
    defaults: DriveLimitLayer;
    overrides: { rows: OverrideRow[]; next: string | null };
}) {
    return (
        <>
            <DefaultsCard initial={defaults} />
            <OverridesCard initial={overrides} />
        </>
    );
}
