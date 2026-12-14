"use client";

/**
 * Filters, as one table in the order they run.
 *
 * Each filter is an automation - WHEN a message arrives, IF these hold, THEN
 * these steps - opened in the same editor Places' automations use, and read
 * back in the table as a sentence, because a filter is something people write
 * once and read a year later trying to work out why a message vanished.
 *
 * A filter applies to all of its owner's mailboxes or to the ones chosen. An
 * organization's filters run first, on the organization's mailboxes, and are
 * changed only by whoever runs its mail; everybody else sees them read only.
 * The order is the rule, so rows are dragged into it (or moved from their
 * menu), the way the AI providers list orders its keys. Every change shows at
 * once and is put back if the server refuses.
 */

import Link from "next/link";
import * as core from "@polaris/core";
import { useRouter, useSearchParams } from "next/navigation";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
    ChevronDown,
    ChevronUp,
    Copy,
    Download,
    MoreHorizontal,
    Pencil,
    Play,
    Plus,
    Share2,
    Trash2,
    Upload
} from "lucide-react";
import {
    Badge,
    Button,
    Checkbox,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    SearchField,
    Select,
    Switch,
    cn,
    settingType,
    useRowSelection,
    useToast
} from "@polaris/ui";
import { searchItems, type SearchField as SearchSpec } from "@polaris/core/search-text";
import { refusalOf } from "@/app/(app)/mail/refusal";
import { useConfirm } from "@/components/confirm-dialog";
import { SelectionBar } from "@/components/selection-bar";
import { ShareDialog } from "@/components/access/share-dialog";
import { ReorderHandle, useReorderRow } from "@/components/reorder-row";
import type { MailLabelView } from "@/lib/mailbox/labels";
import type { MailFolderView } from "@/lib/mailbox/views";
import type { MailFilterOrg, MailFilterView, SharedMailFilter } from "@/lib/mailbox/filters";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { previewFilterAction } from "@/app/(app)/mail/actions";
import {
    deleteFilterAction,
    dismissSharedFilterAction,
    duplicateFilterAction,
    exportFiltersAction,
    reorderFiltersAction,
    runFilterAction,
    saveFilterAction,
    setFilterEnabledAction
} from "./actions";
import { FilterEditor, Saving, draftOf, type FilterDraft, type FilterIssue } from "./filter-editor";
import { ImportDialog, portableSentence, type ImportSource } from "./import-dialog";
import { ScopePicker, type ScopeMailbox } from "./scope-picker";
import * as words from "./filter-words";

/** One of the reader's own mailboxes. */
export interface FilterMailbox {
    readonly id: string;
    readonly address: string;
    readonly label: string;
}

/** What "Filter messages like this" asked for, from the address that opened
 *  this screen - read once, when it opens. */
export interface RuleSeed {
    readonly accountId: string | null;
    readonly from: string;
    /** The sender's name, which names the filter when there is no subject. */
    readonly name: string;
    readonly similar: string;
}

export function seedFrom(params: URLSearchParams | null): RuleSeed | null {
    if (!params) return null;
    const from = (params.get("from") ?? "").trim().slice(0, 320);
    const similar = (params.get("similar") ?? "").trim().slice(0, 500);
    if (!from && !similar) return null;
    const name = core.normalizeMailName(params.get("name") ?? "").slice(0, 80);
    return { accountId: params.get("account"), from, name, similar };
}

/** What the editor is open on: a filter by id, or a new one, with whose it is
 *  and where it applies. A refused save reopens it on what was refused. */
type Editing = {
    readonly id: string | null;
    readonly draft: FilterDraft;
    readonly owner: core.MailFilterOwner;
    readonly scope: core.MailFilterScope;
    readonly issues: readonly FilterIssue[];
    readonly error: string;
};

/** A row on its way to the server. */
type Row = MailFilterView & { readonly saving?: boolean };

/** The table's own filters, beside the search. */
interface Narrowing {
    readonly owner: string;
    readonly mailbox: string;
    readonly enabled: "any" | "on" | "off";
}

const NO_NARROWING: Narrowing = { owner: "any", mailbox: "any", enabled: "any" };

function ownerKey(owner: core.MailFilterOwner): string {
    return owner.kind === "org" ? owner.orgId : "me";
}

function sameScope(left: core.MailFilterScope, right: core.MailFilterScope): boolean {
    if (left.kind !== right.kind) return false;
    if (left.kind === "all" || right.kind === "all") return true;
    return [...left.mailboxes].sort().join() === [...right.mailboxes].sort().join();
}

/** Whether a filter reaches a mailbox, as the table filters by it. */
function reaches(row: MailFilterView, mailboxId: string, mine: ReadonlySet<string>): boolean {
    if (row.scope.kind === "selected") return row.scope.mailboxes.includes(mailboxId);
    return row.owner.kind === "me" ? mine.has(mailboxId) : true;
}

export function RulesView({
    mailboxes,
    folders,
    labels,
    filters,
    orgs,
    more = false,
    shared,
    forwardTargets
}: {
    mailboxes: FilterMailbox[];
    folders: MailFolderView[];
    labels: MailLabelView[];
    filters: MailFilterView[];
    orgs: MailFilterOrg[];
    /** The reader has more filters of their own than the table holds. */
    more?: boolean;
    shared: SharedMailFilter[];
    forwardTargets: string[];
}) {
    const router = useRouter();
    const toast = useToast();
    // A shared filter turned down leaves at once and comes back if that fails.
    const [dismissing, setDismissing] = useState<ReadonlySet<string>>(() => new Set());
    const dismiss = async (id: string) => {
        setDismissing((now) => new Set(now).add(id));
        const answer = await dismissSharedFilterAction(id);
        if (answer.error) {
            setDismissing((now) => {
                const next = new Set(now);
                next.delete(id);
                return next;
            });
            toast.show({ title: answer.error });
            return;
        }
        router.refresh();
    };
    const t = useTranslations("mailSettings");
    const [confirm, confirmDialog] = useConfirm();
    const params = useSearchParams();
    const [seed] = useState(() => seedFrom(params ? new URLSearchParams(params.toString()) : null));

    const mineIds = useMemo(() => new Set(mailboxes.map((one) => one.id)), [mailboxes]);
    const orgById = useMemo(() => new Map(orgs.map((org) => [org.id, org])), [orgs]);
    const addressOf = useMemo(() => {
        const known = new Map<string, string>(mailboxes.map((one) => [one.id, one.address]));
        for (const org of orgs) for (const one of org.mailboxes) known.set(one.id, one.address);
        return known;
    }, [mailboxes, orgs]);
    const myScopeMailboxes = useMemo<ScopeMailbox[]>(
        () => mailboxes.map((one) => ({ id: one.id, address: one.address, hint: one.label })),
        [mailboxes]
    );
    const defaultScope: core.MailFilterScope =
        mailboxes.length === 1
            ? { kind: "selected", mailboxes: [mailboxes[0]!.id] }
            : { kind: "all" };

    // The list as this screen believes it, ahead of the server where a change is
    // on its way. Replaced by what the server says whenever it says something.
    const [rows, setRows] = useState<Row[]>(filters);
    useEffect(() => setRows(filters), [filters]);
    const busy = useRef(new Set<string>());

    const [editing, setEditing] = useState<Editing | null>(() => {
        if (!seed) return null;
        const account = seed.accountId && mineIds.has(seed.accountId) ? seed.accountId : null;
        return {
            id: null,
            draft: {
                name: seed.similar
                    ? t("rules.likeName", { subject: seed.similar }).slice(0, 80)
                    : t("rules.fromName", { name: seed.name || seed.from }).slice(0, 80),
                enabled: true,
                definition: words.blankDefinition(seed),
                applyToExisting: true
            },
            owner: { kind: "me" },
            // The mailbox the message was in, as the filter was always written for.
            scope: account ? { kind: "selected", mailboxes: [account] } : defaultScope,
            issues: [],
            error: ""
        };
    });
    const [sharing, setSharing] = useState<Row | null>(null);
    const [importing, setImporting] = useState<ImportSource | null>(null);
    const fileInput = useRef<HTMLInputElement>(null);

    // --- Search and the table's filters ---------------------------------------
    const [search, setSearch] = useState("");
    const typed = useDeferredValue(search);
    const [narrowing, setNarrowing] = useState<Narrowing>(NO_NARROWING);
    const lookup: words.FilterLookup = useMemo(
        () => ({
            folderName: (id) => folders.find((folder) => folder.id === id)?.name,
            labelName: (id) => labels.find((label) => label.id === id)?.name
        }),
        [folders, labels]
    );
    const scopeText = (row: MailFilterView): string => {
        if (row.scope.kind === "all")
            return row.owner.kind === "org"
                ? t("rules.scope.allOf", { org: orgById.get(row.owner.orgId)?.name ?? "" })
                : t("rules.scope.allMine");
        return row.scope.mailboxes
            .map((id) => addressOf.get(id) ?? t("rules.scope.unknown"))
            .join(", ");
    };
    const fields = useMemo<readonly SearchSpec<Row>[]>(
        () => [
            { text: (row) => row.name },
            { text: (row) => words.describeFilter(row.definition, lookup, t), weight: 0.6 },
            { text: (row) => scopeText(row), weight: 0.5 },
            {
                text: (row) => (row.owner.kind === "org" ? orgById.get(row.owner.orgId)?.name : ""),
                weight: 0.5
            }
        ],
        // scopeText reads addressOf and orgById, both listed.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [lookup, t, addressOf, orgById]
    );
    const narrowed =
        typed.trim() !== "" ||
        narrowing.owner !== "any" ||
        narrowing.mailbox !== "any" ||
        narrowing.enabled !== "any";
    const shown = useMemo(() => {
        const kept = rows.filter(
            (row) =>
                (narrowing.owner === "any" || ownerKey(row.owner) === narrowing.owner) &&
                (narrowing.mailbox === "any" || reaches(row, narrowing.mailbox, mineIds)) &&
                (narrowing.enabled === "any" || row.enabled === (narrowing.enabled === "on"))
        );
        return typed.trim() ? searchItems(kept, typed, fields) : kept;
    }, [rows, narrowing, typed, fields, mineIds]);
    const reorderable = !narrowed;

    const selection = useRowSelection(useMemo(() => shown.map((row) => row.id), [shown]));
    const chosen = rows.filter((row) => selection.isChosen(row.id));
    const [bulkBusy, setBulkBusy] = useState(false);

    /** A run over the inbox leaves forwards out, which is said when the
     *  filter has one. */
    const notForwarded = (definition: core.MailFilterDefinition) =>
        definition.actions.some((step) => step.kind === "forward")
            ? ` ${t("rules.list.notForwarded")}`
            : "";

    // --- Writes -----------------------------------------------------------------
    /** Say a refusal, put the list back, and ask the server for the truth. */
    const refused = (said: string, before: Row[]) => {
        setRows(before);
        toast.show({ title: said });
        router.refresh();
    };

    /** One change, shown at once and undone if refused. */
    const change = (
        key: string,
        optimistic: (current: Row[]) => Row[],
        call: () => Promise<unknown>,
        done?: string
    ) => {
        if (busy.current.has(key)) return;
        busy.current.add(key);
        const before = rows;
        setRows(optimistic);
        void (async () => {
            const answer = await call().catch(() => ({ error: t("rules.list.unreachable") }));
            busy.current.delete(key);
            const said = refusalOf(answer);
            if (said) return refused(said, before);
            if (done) toast.show({ title: done });
            router.refresh();
        })();
    };

    const save = (target: Editing, draft: FilterDraft) => {
        const before = rows;
        const temporary = target.id ?? `new-${core.automationNodeId()}`;
        const shownRow: Row = {
            id: temporary,
            name: draft.name,
            enabled: draft.enabled,
            definition: draft.definition,
            position: 0,
            matchCount: 0,
            lastRunAt: null,
            owner: target.owner,
            scope: target.scope,
            editable: true,
            saving: true
        };
        setRows((current) => {
            if (target.id)
                return current.map((row) =>
                    row.id === target.id
                        ? {
                              ...row,
                              ...shownRow,
                              matchCount: row.matchCount,
                              lastRunAt: row.lastRunAt
                          }
                        : row
                );
            // At the end of its owner's run of rows, where the server puts it.
            const last = current
                .map((row) => ownerKey(row.owner))
                .lastIndexOf(ownerKey(target.owner));
            const at = last === -1 ? (target.owner.kind === "org" ? 0 : current.length) : last + 1;
            return [...current.slice(0, at), shownRow, ...current.slice(at)];
        });
        setEditing(null);
        void (async () => {
            const answer = await saveFilterAction(target.id, {
                filter: draft,
                scope: target.scope,
                owner: target.owner
            }).catch(() => ({ error: t("rules.list.unreachable") }));
            const said = refusalOf(answer);
            if (said) {
                setRows(before);
                const issues =
                    "issues" in answer && Array.isArray(answer.issues)
                        ? (answer.issues as FilterIssue[])
                        : [];
                setEditing({ ...target, draft, issues, error: said });
                return;
            }
            const id = "id" in answer && typeof answer.id === "string" ? answer.id : temporary;
            setRows((current) =>
                current.map((row) => (row.id === temporary ? { ...row, id, saving: false } : row))
            );
            const applied = "applied" in answer ? answer.applied : null;
            const forwards = draft.definition.actions.some((step) => step.kind === "forward")
                ? ` ${t("rules.list.notForwarded")}`
                : "";
            toast.show({
                title:
                    !draft.enabled || target.owner.kind === "org"
                        ? t("rules.saved")
                        : typeof applied === "number"
                          ? `${t("rules.list.savedApplied", { count: applied })}${forwards}`
                          : `${t("rules.list.savedRunning")}${forwards}`
            });
            router.refresh();
        })();
    };

    const toggle = (row: Row, enabled: boolean) =>
        change(
            `toggle-${row.id}`,
            (current) => current.map((one) => (one.id === row.id ? { ...one, enabled } : one)),
            () => setFilterEnabledAction(row.id, enabled)
        );

    /** Move a row within its owner's filters: the only order there is. */
    const move = (from: number, to: number) => {
        const row = rows[from];
        const target = rows[to];
        if (!row || !target || from === to || !row.editable) return;
        if (ownerKey(row.owner) !== ownerKey(target.owner)) return;
        const next = [...rows];
        next.splice(from, 1);
        next.splice(to, 0, row);
        change(
            "order",
            () => next,
            () =>
                reorderFiltersAction({
                    owner: row.owner,
                    ids: next
                        .filter((one) => ownerKey(one.owner) === ownerKey(row.owner))
                        .map((one) => one.id)
                })
        );
    };
    const neighbor = (index: number, by: -1 | 1) => {
        const row = rows[index];
        const other = rows[index + by];
        return Boolean(
            row && other && row.editable && ownerKey(row.owner) === ownerKey(other.owner)
        );
    };

    const duplicate = (row: Row) => {
        const name = t("rules.list.copyName", { name: row.name }).slice(0, 80);
        const at = rows.findIndex((one) => one.id === row.id);
        change(
            `copy-${row.id}`,
            (current) => [
                ...current.slice(0, at + 1),
                {
                    ...row,
                    id: `copy-${row.id}`,
                    name,
                    enabled: false,
                    matchCount: 0,
                    lastRunAt: null,
                    saving: true
                },
                ...current.slice(at + 1)
            ],
            () => duplicateFilterAction(row.id, name),
            t("rules.list.copied")
        );
    };

    const remove = async (row: Row) => {
        const sure = await confirm({
            title: t("rules.list.deleteTitle", { name: row.name }),
            description: t("rules.list.deleteBody"),
            confirmLabel: t("rules.list.delete"),
            danger: true
        });
        if (!sure) return;
        change(
            `delete-${row.id}`,
            (current) => current.filter((one) => one.id !== row.id),
            () => deleteFilterAction(row.id),
            t("rules.list.deleted")
        );
    };

    /** Run a saved filter over the inboxes it applies to, once its owner has
     *  seen how many messages it would touch where that can be counted. */
    const run = async (row: Row) => {
        const one =
            row.scope.kind === "selected" && row.scope.mailboxes.length === 1
                ? row.scope.mailboxes[0]!
                : null;
        const answer = one
            ? await previewFilterAction(one, row.definition.conditions).catch(() => null)
            : null;
        const preview = answer && "preview" in answer ? answer.preview : undefined;
        if (preview && preview.matched === 0 && preview.complete) {
            toast.show({ title: t("rules.apply.nothing", { name: row.name }) });
            return;
        }
        const sure = await confirm({
            title: preview
                ? preview.complete
                    ? t("rules.apply.confirmTitle", { count: preview.matched })
                    : t("rules.apply.confirmTitleAtLeast", { count: preview.matched })
                : t("rules.apply.confirmTitleUnknown"),
            description: `${t("rules.apply.confirmBody")}${notForwarded(row.definition)}`,
            confirmLabel: t("rules.apply.confirm")
        });
        if (!sure) return;
        change(
            `run-${row.id}`,
            (current) => current,
            () => runFilterAction(row.id),
            `${t("rules.list.running", { name: row.name })}${notForwarded(row.definition)}`
        );
    };

    // --- Files ------------------------------------------------------------------
    const download = async (ids: readonly string[]) => {
        const answer = await exportFiltersAction(ids).catch(() => ({
            error: t("rules.list.unreachable")
        }));
        const said = refusalOf(answer);
        if (said || !("file" in answer) || !answer.file) {
            toast.show({ title: said || t("rules.list.unreachable") });
            return;
        }
        const blob = new Blob([`${JSON.stringify(answer.file, null, 2)}\n`], {
            type: "application/json"
        });
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = `mail-filters-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        URL.revokeObjectURL(link.href);
        toast.show({ title: t("rules.export.done", { count: answer.file.filters.length }) });
    };

    const readFile = async (file: File | undefined) => {
        if (!file) return;
        if (file.size > core.MAIL_FILTER_FILE_BYTES) {
            toast.show({ title: t("rules.import.tooBig") });
            return;
        }
        let raw: unknown;
        try {
            raw = JSON.parse(await file.text());
        } catch {
            toast.show({ title: t("rules.import.notJson") });
            return;
        }
        const parsed = core.mailFilterFileSchema.safeParse(raw);
        if (!parsed.success) {
            toast.show({ title: t("rules.import.invalid"), body: parsed.error.issues[0]?.message });
            return;
        }
        setImporting({ kind: "file", file: parsed.data });
    };

    // --- Bulk ------------------------------------------------------------------
    const bulk = async (each: (row: Row) => Promise<unknown>, rowsToDo: readonly Row[]) => {
        setBulkBusy(true);
        let failed = "";
        for (const row of rowsToDo) {
            const said = refusalOf(
                await each(row).catch(() => ({ error: t("rules.list.unreachable") }))
            );
            if (said) failed = said;
        }
        setBulkBusy(false);
        if (failed) toast.show({ title: failed });
        selection.clear();
        router.refresh();
    };
    const chosenEditable = chosen.filter((row) => row.editable);
    const removeChosen = async () => {
        if (chosenEditable.length === 0) return;
        const sure = await confirm({
            title: t("rules.bulk.deleteTitle", { count: chosenEditable.length }),
            description: t("rules.list.deleteBody"),
            confirmLabel: t("rules.list.delete"),
            danger: true
        });
        if (!sure) return;
        const gone = new Set(chosenEditable.map((row) => row.id));
        setRows((current) => current.filter((row) => !gone.has(row.id)));
        await bulk((row) => deleteFilterAction(row.id), chosenEditable);
    };
    const switchChosen = async (enabled: boolean) => {
        const ids = new Set(chosenEditable.map((row) => row.id));
        setRows((current) => current.map((row) => (ids.has(row.id) ? { ...row, enabled } : row)));
        await bulk((row) => setFilterEnabledAction(row.id, enabled), chosenEditable);
    };

    // --- The editor ---------------------------------------------------------------
    if (editing) {
        const org = editing.owner.kind === "org" ? orgById.get(editing.owner.orgId) : undefined;
        const scopeMailboxes: ScopeMailbox[] = org
            ? org.mailboxes.map((one) => ({ id: one.id, address: one.address, hint: one.holder }))
            : myScopeMailboxes;
        const single =
            editing.scope.kind === "selected" && editing.scope.mailboxes.length === 1
                ? editing.scope.mailboxes[0]!
                : null;
        const existing = editing.id ? rows.find((row) => row.id === editing.id) : undefined;
        const checked = core.mailFilterSaveSchema.safeParse({
            filter: editing.draft,
            scope: editing.scope,
            owner: editing.owner
        });
        const scopeIssue =
            editing.scope.kind === "selected" && editing.scope.mailboxes.length === 0
                ? t("rules.scope.pickOne")
                : checked.success
                  ? ""
                  : (checked.error.issues.find((issue) => issue.path[0] === "scope")?.message ??
                    "");
        return (
            <div className="min-w-0">
                {confirmDialog}
                <FilterEditor
                    key={`${editing.id ?? "new"}-${editing.error}`}
                    // The preview looks into one inbox: the one a filter on one
                    // mailbox is on, else the first it applies to. Never for an
                    // organization's, whose managers cannot read that mail.
                    accountId={
                        editing.owner.kind === "org"
                            ? null
                            : (single ??
                              (editing.scope.kind === "selected"
                                  ? editing.scope.mailboxes[0]
                                  : mailboxes[0]?.id) ??
                              null)
                    }
                    initial={editing.draft}
                    isNew={editing.id === null || existing === undefined || editing.error !== ""}
                    folders={
                        single && !org
                            ? folders.filter((folder) => folder.accountId === single)
                            : []
                    }
                    labels={org ? [] : labels}
                    forwardTargets={org ? [] : forwardTargets}
                    mailboxAddresses={mailboxes.map((one) => one.address)}
                    serverIssues={editing.issues}
                    serverError={editing.error}
                    stepKinds={
                        org
                            ? words.STEP_KINDS.filter(
                                  (kind) =>
                                      !(
                                          core.MAIL_FILTER_PERSONAL_STEPS as readonly string[]
                                      ).includes(kind)
                              )
                            : words.STEP_KINDS
                    }
                    scopeChanged={existing ? !sameScope(existing.scope, editing.scope) : false}
                    scopeBlocked={scopeIssue !== ""}
                    scope={
                        // One mailbox of one's own is nothing to choose between,
                        // unless what is saved names something else.
                        !org && scopeMailboxes.length === 1 && !scopeIssue ? null : (
                            <ScopePicker
                                mailboxes={scopeMailboxes}
                                value={editing.scope}
                                onChange={(scope) =>
                                    setEditing((current) =>
                                        current ? { ...current, scope } : current
                                    )
                                }
                                allLabel={
                                    org
                                        ? t("rules.scope.allOf", { org: org.name })
                                        : t("rules.scope.allMine")
                                }
                                issue={scopeIssue}
                            />
                        )
                    }
                    onSave={(draft) => save(editing, draft)}
                    onClose={() => setEditing(null)}
                />
            </div>
        );
    }

    const open = (row: Row) => {
        if (row.saving || !row.editable) return;
        setEditing({
            id: row.id,
            draft: draftOf(row),
            owner: row.owner,
            scope: row.scope,
            issues: [],
            error: ""
        });
    };
    const startNew = (owner: core.MailFilterOwner) =>
        setEditing({
            id: null,
            draft: {
                name: "",
                enabled: true,
                definition: words.blankDefinition(),
                applyToExisting: owner.kind === "me"
            },
            owner,
            scope: owner.kind === "org" ? { kind: "all" } : defaultScope,
            issues: [],
            error: ""
        });
    const mine = rows.filter((row) => row.owner.kind === "me");
    const full = mine.length >= core.MAIL_FILTER_OWNER_LIMIT;
    const managed = orgs.filter((org) => org.manages);
    const readOnlyReason = (row: Row) =>
        row.owner.kind === "org"
            ? t("rules.org.readOnly", { org: orgById.get(row.owner.orgId)?.name ?? "" })
            : "";
    const reorderReason = t("rules.table.filteredNote");

    const ownerOptions = [
        { value: "any", label: t("rules.table.anyOwner") },
        { value: "me", label: t("rules.table.mine") },
        ...orgs.map((org) => ({ value: org.id, label: org.name }))
    ];
    const mailboxOptions = [
        { value: "any", label: t("rules.table.anyMailbox") },
        ...mailboxes.map((one) => ({ value: one.id, label: one.address }))
    ];

    return (
        <div className="flex min-w-0 flex-col gap-3">
            {confirmDialog}
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-[1_1_16rem]">
                    <h2 className="text-[13px] font-medium">{t("rules.tableTitle")}</h2>
                    <p className={settingType.hint}>{t("rules.hint")}</p>
                    {more ? (
                        <p className={cn(settingType.hint, "text-warning-ink")}>
                            {t("rules.list.more", { count: core.MAIL_FILTER_OWNER_LIMIT })}
                        </p>
                    ) : null}
                </div>
                <div className="ms-auto flex flex-wrap items-center gap-2">
                    <input
                        ref={fileInput}
                        type="file"
                        accept="application/json,.json"
                        className="hidden"
                        aria-label={t("rules.import.pick")}
                        onChange={(event) => {
                            void readFile(event.target.files?.[0]);
                            event.target.value = "";
                        }}
                    />
                    <Button variant="ghost" onClick={() => fileInput.current?.click()}>
                        <Upload className="size-4 shrink-0" aria-hidden />
                        {t("rules.import.button")}
                    </Button>
                    {managed.length > 0 ? (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button variant="secondary">
                                    <Plus className="size-4 shrink-0" aria-hidden />
                                    {t("rules.new")}
                                    <ChevronDown className="size-4 shrink-0" aria-hidden />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                <DropdownMenuItem
                                    disabled={full}
                                    onSelect={() => startNew({ kind: "me" })}
                                >
                                    {t("rules.org.forMe")}
                                </DropdownMenuItem>
                                {managed.map((org) => (
                                    <DropdownMenuItem
                                        key={org.id}
                                        onSelect={() => startNew({ kind: "org", orgId: org.id })}
                                    >
                                        {t("rules.org.forOrg", { org: org.name })}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    ) : (
                        <Button
                            variant="secondary"
                            disabled={full}
                            title={full ? t("rules.list.full") : undefined}
                            onClick={() => startNew({ kind: "me" })}
                        >
                            <Plus className="size-4 shrink-0" aria-hidden />
                            {t("rules.new")}
                        </Button>
                    )}
                </div>
            </div>

            {shared.length > 0 ? (
                <section className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3">
                    <h3 className={cn(settingType.body, "font-medium")}>
                        {t("rules.shared.title")}
                    </h3>
                    <ul className="flex min-w-0 flex-col gap-2">
                        {shared
                            .filter((one) => !dismissing.has(one.id))
                            .map((one) => (
                                <li
                                    key={one.id}
                                    className="flex min-w-0 flex-wrap items-start gap-2"
                                >
                                    <div className="min-w-0 flex-[1_1_16rem]">
                                        <p
                                            className={cn(settingType.body, "truncate font-medium")}
                                            title={one.filter.name}
                                        >
                                            {one.filter.name}
                                        </p>
                                        <p
                                            className={cn(
                                                settingType.hint,
                                                "break-words [overflow-wrap:anywhere]"
                                            )}
                                        >
                                            {t("rules.shared.from", { from: one.from })}{" "}
                                            {portableSentence(one.filter, t)}
                                        </p>
                                    </div>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        className="ms-auto shrink-0"
                                        disabled={full}
                                        title={full ? t("rules.list.full") : undefined}
                                        onClick={() =>
                                            setImporting({
                                                kind: "shared",
                                                id: one.id,
                                                from: one.from,
                                                filter: one.filter
                                            })
                                        }
                                    >
                                        {t("rules.shared.accept")}
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        className="shrink-0"
                                        disabled={dismissing.has(one.id)}
                                        onClick={() => void dismiss(one.id)}
                                    >
                                        {t("rules.shared.dismiss")}
                                    </Button>
                                </li>
                            ))}
                    </ul>
                </section>
            ) : null}

            {/* The toolbar every Polaris list has: search, then filters. */}
            {rows.length > 1 ? (
                <div className="flex flex-wrap items-center gap-2">
                    <SearchField
                        wrapperClassName="flex-1 basis-48"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder={t("rules.table.search")}
                        aria-label={t("rules.table.search")}
                        maxLength={200}
                    />
                    {orgs.length > 0 ? (
                        <Select
                            value={narrowing.owner}
                            onValueChange={(owner) =>
                                setNarrowing((current) => ({ ...current, owner }))
                            }
                            aria-label={t("rules.table.ownerLabel")}
                            className="w-44"
                            options={ownerOptions}
                        />
                    ) : null}
                    {mailboxes.length > 1 ? (
                        <Select
                            value={narrowing.mailbox}
                            onValueChange={(mailbox) =>
                                setNarrowing((current) => ({ ...current, mailbox }))
                            }
                            aria-label={t("rules.table.mailboxLabel")}
                            className="w-52"
                            options={mailboxOptions}
                        />
                    ) : null}
                    <Select
                        value={narrowing.enabled}
                        onValueChange={(enabled) =>
                            setNarrowing((current) => ({
                                ...current,
                                enabled: enabled as Narrowing["enabled"]
                            }))
                        }
                        aria-label={t("rules.table.enabledLabel")}
                        className="w-36"
                        options={[
                            { value: "any", label: t("rules.table.anyState") },
                            { value: "on", label: t("rules.on") },
                            { value: "off", label: t("rules.off") }
                        ]}
                    />
                </div>
            ) : null}

            {!reorderable && rows.length > 1 ? (
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="min-w-0 flex-[1_1_16rem]">{reorderReason}</span>
                    <Button
                        size="sm"
                        variant="ghost"
                        className="ms-auto shrink-0"
                        onClick={() => {
                            setSearch("");
                            setNarrowing(NO_NARROWING);
                        }}
                    >
                        {t("rules.table.showOrder")}
                    </Button>
                </div>
            ) : null}

            {chosen.length > 0 ? (
                <SelectionBar
                    count={chosen.length}
                    label={t("rules.bulk.label")}
                    busy={bulkBusy}
                    onDelete={() => void removeChosen()}
                    onClear={selection.clear}
                >
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={bulkBusy}
                        onClick={() => void download(chosen.map((row) => row.id))}
                    >
                        <Download className="size-4 shrink-0" aria-hidden />
                        {t("rules.export.button")}
                    </Button>
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={bulkBusy || chosenEditable.length === 0}
                        onClick={() => void switchChosen(true)}
                    >
                        {t("rules.bulk.turnOn")}
                    </Button>
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={bulkBusy || chosenEditable.length === 0}
                        onClick={() => void switchChosen(false)}
                    >
                        {t("rules.bulk.turnOff")}
                    </Button>
                </SelectionBar>
            ) : null}

            <div
                className="overflow-x-auto rounded-lg border border-border"
                onKeyDown={selection.onKeyDown}
            >
                <table className="w-full text-sm">
                    <thead className="bg-surface/60 text-start text-xs text-muted-foreground">
                        <tr>
                            <th className="w-8 px-2 py-2">
                                <Checkbox
                                    aria-label={t("rules.bulk.selectAll")}
                                    checked={selection.all}
                                    indeterminate={selection.some}
                                    disabled={shown.length === 0}
                                    onChange={selection.toggleAll}
                                />
                            </th>
                            <th scope="col" className="w-10 px-2 py-2 text-start font-medium">
                                <span className="sr-only sm:not-sr-only">#</span>
                            </th>
                            <th
                                scope="col"
                                className="w-full min-w-40 max-w-0 px-3 py-2 text-start font-medium"
                            >
                                {t("rules.table.filter")}
                            </th>
                            <th
                                scope="col"
                                className="hidden whitespace-nowrap px-3 py-2 text-start font-medium md:table-cell"
                            >
                                {t("rules.table.appliesTo")}
                            </th>
                            <th
                                scope="col"
                                className="hidden whitespace-nowrap px-3 py-2 text-end font-medium lg:table-cell"
                            >
                                {t("rules.table.matched")}
                            </th>
                            <th scope="col" className="px-3 py-2">
                                <span className="sr-only">{t("rules.table.actions")}</span>
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {shown.length === 0 ? (
                            <tr>
                                <td
                                    colSpan={6}
                                    className="px-3 py-8 text-center text-muted-foreground"
                                >
                                    {rows.length === 0
                                        ? t("rules.empty")
                                        : t("rules.table.noMatch")}
                                </td>
                            </tr>
                        ) : (
                            shown.map((row) => {
                                const index = rows.indexOf(row);
                                return (
                                    <FilterRow
                                        key={row.id}
                                        row={row}
                                        index={index}
                                        reorderable={reorderable && row.editable && !row.saving}
                                        reorderReason={
                                            row.editable ? reorderReason : readOnlyReason(row)
                                        }
                                        sentence={words.describeFilter(row.definition, lookup, t)}
                                        scope={scopeText(row)}
                                        orgName={
                                            row.owner.kind === "org"
                                                ? (orgById.get(row.owner.orgId)?.name ?? "")
                                                : ""
                                        }
                                        readOnlyReason={readOnlyReason(row)}
                                        forwardTargets={forwardTargets}
                                        chosen={selection.isChosen(row.id)}
                                        canUp={reorderable && neighbor(index, -1)}
                                        canDown={reorderable && neighbor(index, 1)}
                                        full={full}
                                        onChoose={(event) => selection.pressBox(row.id, event)}
                                        onRowPress={(event) =>
                                            void selection.pressRow(row.id, event)
                                        }
                                        onMove={move}
                                        onOpen={() => open(row)}
                                        onToggle={(enabled) => toggle(row, enabled)}
                                        onRun={() => void run(row)}
                                        onDuplicate={() => duplicate(row)}
                                        onShare={() => setSharing(row)}
                                        onExport={() => void download([row.id])}
                                        onRemove={() => void remove(row)}
                                    />
                                );
                            })
                        )}
                    </tbody>
                </table>
            </div>

            {sharing ? (
                <ShareDialog
                    open
                    onOpenChange={(next) => (next ? undefined : setSharing(null))}
                    subject="mail.filter"
                    subjectId={sharing.id}
                    name={sharing.name}
                    notice={<p className={settingType.hint}>{t("rules.share.notice")}</p>}
                />
            ) : null}
            {importing ? (
                <ImportDialog
                    source={importing}
                    mailboxes={myScopeMailboxes}
                    folders={folders}
                    labels={labels}
                    onClose={() => setImporting(null)}
                    onDone={() => {
                        setImporting(null);
                        router.refresh();
                    }}
                />
            ) : null}
        </div>
    );
}

function FilterRow({
    row,
    index,
    reorderable,
    reorderReason,
    sentence,
    scope,
    orgName,
    readOnlyReason,
    forwardTargets,
    chosen,
    canUp,
    canDown,
    full,
    onChoose,
    onRowPress,
    onMove,
    onOpen,
    onToggle,
    onRun,
    onDuplicate,
    onShare,
    onExport,
    onRemove
}: {
    row: Row;
    index: number;
    reorderable: boolean;
    reorderReason: string;
    sentence: string;
    scope: string;
    orgName: string;
    readOnlyReason: string;
    forwardTargets: readonly string[];
    chosen: boolean;
    canUp: boolean;
    canDown: boolean;
    full: boolean;
    onChoose: (event: React.MouseEvent) => void;
    onRowPress: (event: React.MouseEvent) => void;
    onMove: (from: number, to: number) => void;
    onOpen: () => void;
    onToggle: (enabled: boolean) => void;
    onRun: () => void;
    onDuplicate: () => void;
    onShare: () => void;
    onExport: () => void;
    onRemove: () => void;
}) {
    const t = useTranslations("mailSettings");
    const { over, rowProps } = useReorderRow({ index, reorderable, onMove });
    const stops = core.mailFilterStops(row.definition);
    const personal = row.owner.kind === "me";
    // Forwards are only sent to a verified address, so one that is not verified
    // (any more) is a step that does nothing.
    const unverified = row.definition.actions.flatMap((step) =>
        step.kind === "forward" && !forwardTargets.some((one) => core.sameAddress(one, step.to))
            ? [step.to]
            : []
    );
    return (
        <tr
            {...rowProps}
            aria-selected={chosen}
            onClick={onRowPress}
            className={cn(
                "border-t border-border align-top",
                over && "bg-muted/40",
                chosen && "bg-primary/5",
                !row.enabled && "opacity-70"
            )}
        >
            <td className="px-2 py-2">
                <Checkbox
                    aria-label={t("rules.bulk.selectNamed", { name: row.name })}
                    checked={chosen}
                    onClick={(event) => {
                        event.stopPropagation();
                        onChoose(event);
                    }}
                    onChange={() => undefined}
                />
            </td>
            <ReorderHandle index={index} reorderable={reorderable} reorderReason={reorderReason} />
            <td className="w-full max-w-0 px-3 py-2">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    {row.editable ? (
                        <button
                            type="button"
                            className="flex min-w-0 max-w-full items-center gap-1.5 text-start font-medium hover:underline disabled:no-underline"
                            disabled={row.saving}
                            title={t("rules.list.editNamed", { name: row.name })}
                            onClick={(event) => {
                                event.stopPropagation();
                                onOpen();
                            }}
                        >
                            <span className="min-w-0 truncate" title={row.name}>
                                {row.name}
                            </span>
                            {row.saving ? <Saving /> : null}
                        </button>
                    ) : (
                        <span className="min-w-0 truncate font-medium" title={row.name}>
                            {row.name}
                        </span>
                    )}
                    {row.owner.kind === "org" ? (
                        <Badge className="shrink-0" title={readOnlyReason || undefined}>
                            {t("rules.org.badge", { org: orgName })}
                        </Badge>
                    ) : null}
                    {row.enabled ? null : <Badge className="shrink-0">{t("rules.off")}</Badge>}
                    {stops ? <Badge className="shrink-0">{t("rules.table.stops")}</Badge> : null}
                </div>
                <p className={cn(settingType.hint, "break-words [overflow-wrap:anywhere]")}>
                    {sentence}
                </p>
                {/* Below md the column is folded into the row. */}
                <p className={cn(settingType.hint, "truncate md:hidden")} title={scope}>
                    {t("rules.table.appliesTo")}: {scope}
                </p>
                {unverified.length > 0 ? (
                    <p
                        className={cn(
                            settingType.small,
                            "break-words text-warning [overflow-wrap:anywhere]"
                        )}
                    >
                        {t("rules.list.unverified", { to: unverified.join(", ") })}{" "}
                        <Link
                            href="/account/details"
                            className="underline underline-offset-2 hover:text-foreground"
                        >
                            {t("rules.editor.verifyAddress")}
                        </Link>
                    </p>
                ) : null}
            </td>
            <td className="hidden max-w-48 px-3 py-2 md:table-cell">
                <span className="block truncate" title={scope}>
                    {scope}
                </span>
            </td>
            <td className="hidden whitespace-nowrap px-3 py-2 text-end tabular-nums lg:table-cell">
                {row.matchCount}
            </td>
            <td className="px-3 py-2" onClick={(event) => event.stopPropagation()}>
                <div className="flex items-center justify-end gap-0.5">
                    <span className="inline-flex" title={row.editable ? undefined : readOnlyReason}>
                        <Switch
                            checked={row.enabled}
                            disabled={row.saving || !row.editable}
                            aria-label={t("rules.list.enabledNamed", { name: row.name })}
                            onChange={onToggle}
                        />
                    </span>
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                size="icon"
                                disabled={row.saving}
                                aria-label={t("rules.list.moreNamed", { name: row.name })}
                                title={t("rules.list.moreNamed", { name: row.name })}
                            >
                                <MoreHorizontal className="size-4 shrink-0" aria-hidden />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="min-w-44">
                            {row.editable ? (
                                <DropdownMenuItem onSelect={onOpen}>
                                    <Pencil className="size-4 shrink-0" aria-hidden />
                                    {t("rules.list.edit")}
                                </DropdownMenuItem>
                            ) : null}
                            <DropdownMenuItem
                                disabled={!canUp}
                                onSelect={() => onMove(index, index - 1)}
                            >
                                <ChevronUp className="size-4 shrink-0" aria-hidden />
                                {t("rules.list.up")}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                                disabled={!canDown}
                                onSelect={() => onMove(index, index + 1)}
                            >
                                <ChevronDown className="size-4 shrink-0" aria-hidden />
                                {t("rules.list.down")}
                            </DropdownMenuItem>
                            {reorderable ? null : (
                                <p className="max-w-56 px-2 py-1 text-xs text-muted-foreground">
                                    {reorderReason}
                                </p>
                            )}
                            {personal ? (
                                <DropdownMenuItem onSelect={onRun}>
                                    <Play className="size-4 shrink-0" aria-hidden />
                                    {t("rules.list.run")}
                                </DropdownMenuItem>
                            ) : null}
                            {row.editable ? (
                                <DropdownMenuItem
                                    disabled={full && personal}
                                    onSelect={onDuplicate}
                                >
                                    <Copy className="size-4 shrink-0" aria-hidden />
                                    {t("rules.list.duplicate")}
                                </DropdownMenuItem>
                            ) : null}
                            {personal ? (
                                <DropdownMenuItem onSelect={onShare}>
                                    <Share2 className="size-4 shrink-0" aria-hidden />
                                    {t("rules.share.button")}
                                </DropdownMenuItem>
                            ) : null}
                            <DropdownMenuItem onSelect={onExport}>
                                <Download className="size-4 shrink-0" aria-hidden />
                                {t("rules.export.one")}
                            </DropdownMenuItem>
                            {row.editable ? (
                                <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem variant="danger" onSelect={onRemove}>
                                        <Trash2 className="size-4 shrink-0" aria-hidden />
                                        {t("rules.list.delete")}
                                    </DropdownMenuItem>
                                </>
                            ) : (
                                <p className="max-w-56 px-2 py-1 text-xs text-muted-foreground">
                                    {readOnlyReason}
                                </p>
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            </td>
        </tr>
    );
}
