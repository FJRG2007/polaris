"use client";

/**
 * Competitors, and the things that actually matter, in a table several people
 * can fill in at once.
 *
 * Why this is its own kind rather than a spreadsheet is `comparison.ts` in
 * @polaris/core, and the short version is that a cell here is not a number - it
 * is a claim, the evidence for it, where to check, and when somebody last did.
 * What this file adds is the one thing a screen can add to that: **it says how
 * old every claim is, right there in the table.** A comparison whose numbers are
 * from last March, presented as current, is worse than no comparison at all.
 *
 * Rows are criteria and columns are competitors, which is the way round these
 * are read: a person opens one to answer "how do we compare on price", and that
 * is a row.
 *
 * Everything is stored in the shared document, so two people filling in
 * different rows is two independent changes - see `use-office-document`.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import * as Y from "yjs";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as core from "@polaris/core";
import { useDisplayFormat } from "@/components/display-format";
import { PositioningMap } from "./positioning-map";
import { useOfficeDocument } from "@/app/(app)/office/use-office-document";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { CircleAlert, Link2, Pencil, Plus, Trash2, TriangleAlert } from "lucide-react";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    ScrollRow,
    Select,
    Textarea,
    cn,
    isDirty,
    useToast
} from "@polaris/ui";

/** Where each half of the table lives in the shared document. */
const SUBJECTS = "subjects";
const CRITERIA = "criteria";
const CELLS = "cells";

export function ComparisonEditor({
    documentId,
    content,
    editable
}: {
    documentId: string;
    content: number[] | null;
    editable: boolean;
}) {
    const t = useTranslations("office");
    const { doc } = useOfficeDocument({ documentId, content, editable });
    const subjects = useMemo(() => doc.getArray<core.Subject>(SUBJECTS), [doc]);
    const criteria = useMemo(() => doc.getArray<core.Criterion>(CRITERIA), [doc]);
    const cells = useMemo(() => doc.getMap<core.Cell>(CELLS), [doc]);

    /** Which of the two readings is on screen. */
    const [view, setView] = useState<"table" | "map">("table");
    /** Which competitor is being described, or null. */
    const [describing, setDescribing] = useState<string | null>(null);

    // Redrawn whenever the document moves, from wherever. `useSyncExternalStore`
    // rather than a state mirror: the document is the state, and a copy of it in
    // React is a second thing to keep in step.
    const version = useDocumentVersion(doc);
    const columns = useMemo(() => subjects.toArray(), [subjects, version]);
    const rows = useMemo(
        // Heaviest first, so what matters most is what somebody reads first.
        () => [...criteria.toArray()].sort((left, right) => right.weight - left.weight),
        [criteria, version]
    );

    const [editing, setEditing] = useState<{ subjectId: string; criterionId: string } | null>(null);

    /** The answers as a plain map, for the reading that walks all of them at
     *  once. Rebuilt with the document rather than read live, because the map is
     *  a picture of a moment and a shared type is not one. */
    const cellMap = useMemo(() => new Map(cells), [cells, version]);

    const cellOf = useCallback(
        (subjectId: string, criterionId: string): core.Cell =>
            cells.get(core.cellKey(subjectId, criterionId)) ?? core.EMPTY_CELL,
        [cells, version]
    );

    return (
        <div className="min-h-0 flex-1 overflow-auto overscroll-contain">
            <div className="mx-auto w-full max-w-6xl p-4 sm:p-6">
                {/* Two ways of reading the same answers, and both are the point:
                    the table is where the work is done and the map is what the
                    work was for. Kept as one document rather than two, so a
                    picture can never quietly disagree with the table under it. */}
                {columns.length > 0 || rows.length > 0 ? (
                    <ScrollRow
                        className="-mx-1 mb-3 flex items-center gap-1 px-1"
                        role="tablist"
                        aria-label={t("comparison.howToReadThis")}
                    >
                        {(["table", "map"] as const).map((one) => (
                            <button
                                key={one}
                                type="button"
                                role="tab"
                                aria-selected={view === one}
                                onClick={() => setView(one)}
                                className={cn(
                                    "shrink-0 rounded-md px-2.5 py-1 text-[13px]",
                                    view === one
                                        ? "bg-card font-medium text-foreground"
                                        : "text-muted-foreground hover:bg-card hover:text-foreground"
                                )}
                            >
                                {one === "table"
                                    ? t("comparison.table")
                                    : t("comparison.positioningMap")}
                            </button>
                        ))}
                    </ScrollRow>
                ) : null}

                {view === "map" && (columns.length > 0 || rows.length > 0) ? (
                    <PositioningMap subjects={columns} criteria={rows} cells={cellMap} />
                ) : columns.length === 0 && rows.length === 0 ? (
                    <Empty editable={editable} onStart={() => seed(doc)} />
                ) : (
                    /* Its own scroller: a comparison of nine competitors is wider
                       than any screen, and a table that widened the page would
                       take the whole app sideways with it. */
                    <div className="overflow-x-auto rounded-lg border border-border">
                        <table className="w-full min-w-[40rem] border-collapse text-[13px]">
                            <thead>
                                <tr className="border-b border-border bg-surface">
                                    <th className="sticky start-0 z-10 min-w-48 bg-surface px-3 py-2 text-start font-medium">
                                        {t("comparison.criterion")}
                                    </th>
                                    {columns.map((subject) => (
                                        <th
                                            key={subject.id}
                                            className={cn(
                                                "min-w-40 px-3 py-2 text-start font-medium",
                                                // The column that is ours reads
                                                // differently, because the gap is
                                                // the point of the exercise.
                                                subject.us && "bg-primary/5 text-foreground"
                                            )}
                                        >
                                            <span className="flex items-center gap-1.5">
                                                {subject.url ? (
                                                    <a
                                                        href={subject.url}
                                                        target="_blank"
                                                        rel="noopener noreferrer nofollow"
                                                        className="truncate hover:underline"
                                                    >
                                                        {subject.name}
                                                    </a>
                                                ) : (
                                                    <span className="truncate" title={subject.name}>
                                                        {subject.name}
                                                    </span>
                                                )}
                                                {subject.us ? (
                                                    <Badge variant="primary">
                                                        {t("comparison.us")}
                                                    </Badge>
                                                ) : null}
                                                {editable ? (
                                                    <>
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            className="ms-auto"
                                                            aria-label={t(
                                                                "comparison.describeNamed",
                                                                { name: subject.name }
                                                            )}
                                                            title={t("comparison.whatTheyDo")}
                                                            onClick={() =>
                                                                setDescribing(subject.id)
                                                            }
                                                        >
                                                            <Pencil
                                                                className="size-3.5 shrink-0"
                                                                aria-hidden
                                                            />
                                                        </Button>
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            aria-label={t(
                                                                "comparison.removeNamed",
                                                                { name: subject.name }
                                                            )}
                                                            title={t("comparison.remove")}
                                                            onClick={() =>
                                                                removeSubject(doc, subject.id)
                                                            }
                                                        >
                                                            <Trash2
                                                                className="size-3.5 shrink-0"
                                                                aria-hidden
                                                            />
                                                        </Button>
                                                    </>
                                                ) : null}
                                            </span>
                                            {subject.does ? (
                                                <span
                                                    className="mt-0.5 block truncate text-[11px] font-normal text-muted-foreground"
                                                    title={subject.does}
                                                >
                                                    {subject.does}
                                                </span>
                                            ) : null}
                                        </th>
                                    ))}
                                    {editable ? (
                                        <th className="w-10 px-2 py-2">
                                            <AddSubject doc={doc} />
                                        </th>
                                    ) : null}
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((criterion) => (
                                    <tr key={criterion.id} className="border-b border-border/60">
                                        <th
                                            scope="row"
                                            className="sticky start-0 z-10 bg-background px-3 py-2 text-start align-top font-normal"
                                        >
                                            <span className="block truncate font-medium">
                                                {criterion.name}
                                            </span>
                                            <span className="block text-[12px] text-muted-foreground">
                                                {core.CRITERION_KIND_LABELS[criterion.kind]}
                                                {criterion.note ? ` - ${criterion.note}` : ""}
                                            </span>
                                        </th>
                                        {columns.map((subject) => (
                                            <CellBox
                                                key={subject.id}
                                                cell={cellOf(subject.id, criterion.id)}
                                                kind={criterion.kind}
                                                editable={editable}
                                                onOpen={() =>
                                                    setEditing({
                                                        subjectId: subject.id,
                                                        criterionId: criterion.id
                                                    })
                                                }
                                            />
                                        ))}
                                        {editable ? (
                                            <td className="px-2 py-2 align-top">
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    aria-label={t("comparison.removeNamed", {
                                                        name: criterion.name
                                                    })}
                                                    title={t("comparison.remove")}
                                                    onClick={() =>
                                                        removeCriterion(doc, criterion.id)
                                                    }
                                                >
                                                    <Trash2
                                                        className="size-3.5 shrink-0"
                                                        aria-hidden
                                                    />
                                                </Button>
                                            </td>
                                        ) : null}
                                    </tr>
                                ))}
                                {editable ? (
                                    <tr>
                                        <td className="px-3 py-2" colSpan={columns.length + 2}>
                                            <AddCriterion doc={doc} />
                                        </td>
                                    </tr>
                                ) : null}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {editing ? (
                <CellDialog
                    doc={doc}
                    subject={columns.find((one) => one.id === editing.subjectId) ?? null}
                    criterion={rows.find((one) => one.id === editing.criterionId) ?? null}
                    cell={cellOf(editing.subjectId, editing.criterionId)}
                    onClose={() => setEditing(null)}
                />
            ) : null}

            {describing
                ? (() => {
                      const subject = columns.find((one) => one.id === describing);
                      // Removed while the form was open, which is ordinary in a
                      // shared document rather than an error.
                      return subject ? (
                          <SubjectDialog
                              doc={doc}
                              subject={subject}
                              onClose={() => setDescribing(null)}
                          />
                      ) : null;
                  })()
                : null}
        </div>
    );
}

/** One answer, with how old it is said beside it. */
function CellBox({
    cell,
    kind,
    editable,
    onOpen
}: {
    cell: core.Cell;
    kind: core.CriterionKind;
    editable: boolean;
    onOpen: () => void;
}) {
    const t = useTranslations("office");
    const format = useDisplayFormat();
    const read = core.cellReads(cell, kind);
    const stale = core.isStale(cell.checkedAt);
    return (
        <td className="px-3 py-2 align-top">
            <button
                type="button"
                disabled={!editable}
                onClick={onOpen}
                className={cn(
                    "w-full rounded-md px-2 py-1.5 text-start transition-colors",
                    editable && "hover:bg-muted",
                    !editable && "cursor-default"
                )}
            >
                {read ? (
                    <span className="block truncate" title={read}>
                        {read}
                    </span>
                ) : (
                    <span className="block text-muted-foreground">
                        {t("comparison.notAnswered")}
                    </span>
                )}
                {cell.evidence ? (
                    <span className="mt-0.5 block truncate text-[12px] text-muted-foreground">
                        {cell.evidence}
                    </span>
                ) : null}
                {/* The two things a spreadsheet cannot say. Unchecked and out of
                    date are different facts and they are said differently: one is
                    "nobody has looked", the other is "somebody looked, a while
                    ago". */}
                {read && !cell.checkedAt ? (
                    <span className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground">
                        <CircleAlert className="size-3 shrink-0" aria-hidden />
                        {t("comparison.nobodyHasCheckedThis")}
                    </span>
                ) : null}
                {stale ? (
                    <span className="mt-1 flex items-center gap-1 text-[11px] text-warning">
                        <TriangleAlert className="size-3 shrink-0" aria-hidden />
                        {t("comparison.checkedOn", { date: format.date(new Date(cell.checkedAt)) })}
                    </span>
                ) : null}
                {cell.source ? (
                    <span className="mt-1 flex items-center gap-1 truncate text-[11px] text-muted-foreground">
                        <Link2 className="size-3 shrink-0" aria-hidden />
                        {sourceReads(cell.source)}
                    </span>
                ) : null}
            </button>
        </td>
    );
}

/**
 * Who a competitor is, rather than how they score.
 *
 * Their name, their site and one line saying what they do - which is the thing a
 * comparison is always missing when somebody comes back to it. The table says
 * how they rate and nothing says who they are, and a point on the positioning
 * map is a dot with a brand name on it until this is filled in.
 */
function SubjectDialog({
    doc,
    subject,
    onClose
}: {
    doc: Y.Doc;
    subject: core.Subject;
    onClose: () => void;
}) {
    const t = useTranslations("office");
    const [name, setName] = useState(subject.name);
    const [url, setUrl] = useState(subject.url);
    const [does, setDoes] = useState(subject.does);

    const save = (): void => {
        const parsed = core.subjectSchema.safeParse({ name, url, does, us: subject.us });
        if (!parsed.success) return;
        const list = doc.getArray<core.Subject>(SUBJECTS);
        const at = list.toArray().findIndex((one) => one.id === subject.id);
        if (at < 0) return;
        doc.transact(() => {
            list.delete(at, 1);
            list.insert(at, [{ ...subject, ...parsed.data }]);
        });
        onClose();
    };

    return (
        <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>{subject.name}</DialogTitle>
                    <DialogDescription>{t("comparison.whatTheyDoSoThis")}</DialogDescription>
                </DialogHeader>
                <div className="space-y-3">
                    <label className="block">
                        <span className="mb-1 block text-[12px] text-muted-foreground">
                            {t("comparison.name")}
                        </span>
                        <Input value={name} onChange={(event) => setName(event.target.value)} />
                    </label>
                    <label className="block">
                        <span className="mb-1 block text-[12px] text-muted-foreground">
                            {t("comparison.theirSite")}
                        </span>
                        <Input
                            value={url}
                            inputMode="url"
                            placeholder="https://acme.example"
                            onChange={(event) => setUrl(event.target.value)}
                        />
                    </label>
                    <label className="block">
                        <span className="mb-1 block text-[12px] text-muted-foreground">
                            {t("comparison.whatTheyDo")}
                        </span>
                        <Textarea
                            rows={3}
                            value={does}
                            placeholder={t("comparison.sellsTheSameThingTo")}
                            onChange={(event) => setDoes(event.target.value)}
                        />
                    </label>
                    <div className="flex justify-end gap-2">
                        <Button variant="secondary" onClick={onClose}>
                            {t("comparison.cancel")}
                        </Button>
                        <Button
                            // The competitor as it already reads: nothing to save.
                            disabled={
                                !isDirty(
                                    { name: subject.name, url: subject.url, does: subject.does },
                                    { name, url, does }
                                )
                            }
                            onClick={save}
                        >
                            {t("comparison.save")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/** The four fields, on one form. Filling in a claim and filling in why anybody
 *  believes it are the same act, and splitting them is how the evidence column
 *  ends up empty. */
function CellDialog({
    doc,
    subject,
    criterion,
    cell,
    onClose
}: {
    doc: Y.Doc;
    subject: core.Subject | null;
    criterion: core.Criterion | null;
    cell: core.Cell;
    onClose: () => void;
}) {
    const t = useTranslations("office");
    const toast = useToast();
    const [value, setValue] = useState(cell.value);
    const [evidence, setEvidence] = useState(cell.evidence);
    const [source, setSource] = useState(cell.source);
    if (!subject || !criterion) return null;

    return (
        <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>
                        {subject.name} - {criterion.name}
                    </DialogTitle>
                    <DialogDescription>
                        {criterion.note || core.CRITERION_KIND_HINTS[criterion.kind]}
                    </DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
                        {t("comparison.theAnswer")}
                        <Answer kind={criterion.kind} value={value} onChange={setValue} />
                    </label>
                    <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
                        {t("comparison.whyWhatYouActuallySaw")}
                        <Textarea
                            rows={3}
                            value={evidence}
                            placeholder={t("comparison.theirPricingPageListsIt")}
                            onChange={(event) => setEvidence(event.target.value)}
                        />
                    </label>
                    <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
                        {t("comparison.whereToCheck")}
                        <Input
                            value={source}
                            placeholder="https://"
                            onChange={(event) => setSource(event.target.value)}
                        />
                    </label>
                    <div className="flex justify-end gap-2">
                        <Button variant="ghost" onClick={onClose}>
                            {t("comparison.cancel")}
                        </Button>
                        <Button
                            onClick={() => {
                                const parsed = core.cellSchema.safeParse({
                                    value,
                                    evidence,
                                    source,
                                    // Saving IS checking. The date is not a field
                                    // somebody has to remember to change, which is
                                    // exactly how it ends up wrong.
                                    checkedAt: new Date().toISOString()
                                });
                                if (!parsed.success) {
                                    toast.show({
                                        title:
                                            parsed.error.issues[0]?.message ??
                                            t("comparison.thatDidNotSave")
                                    });
                                    return;
                                }
                                doc.getMap<core.Cell>(CELLS).set(
                                    core.cellKey(subject.id, criterion.id),
                                    parsed.data
                                );
                                onClose();
                            }}
                        >
                            {t("comparison.save")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/** The field the answer is given in, which is the whole reason a criterion has a
 *  kind: a rating people type by hand is a rating nobody can compare. */
function Answer({
    kind,
    value,
    onChange
}: {
    kind: core.CriterionKind;
    value: string;
    onChange: (next: string) => void;
}) {
    const t = useTranslations("office");
    if (kind === "rating") {
        return (
            <Select
                value={value}
                aria-label={t("comparison.rating")}
                placeholder={t("comparison.pickOne")}
                onValueChange={onChange}
                options={core.RATING_SCALE.map((score) => ({
                    value: String(score),
                    label: core.RATING_LABELS[score] ?? String(score)
                }))}
            />
        );
    }
    if (kind === "yesNo") {
        return (
            <Select
                value={value}
                aria-label={t("comparison.yesOrNo")}
                placeholder={t("comparison.pickOne")}
                onValueChange={onChange}
                options={core.YES_NO_ANSWERS.map((one) => ({
                    value: one,
                    label: core.YES_NO_LABELS[one]
                }))}
            />
        );
    }
    return <Input value={value} onChange={(event) => onChange(event.target.value)} />;
}

function AddSubject({ doc }: { doc: Y.Doc }) {
    const t = useTranslations("office");
    const [name, setName] = useState("");
    const [open, setOpen] = useState(false);
    if (!open) {
        return (
            <Button
                variant="ghost"
                size="icon"
                aria-label={t("comparison.addACompetitor")}
                title={t("comparison.addACompetitor")}
                onClick={() => setOpen(true)}
            >
                <Plus className="size-4 shrink-0" aria-hidden />
            </Button>
        );
    }
    const add = (): void => {
        const parsed = core.subjectSchema.safeParse({ name });
        if (!parsed.success) return;
        doc.getArray<core.Subject>(SUBJECTS).push([
            {
                id: randomUuid(),
                name: parsed.data.name,
                url: parsed.data.url,
                does: parsed.data.does,
                us: false
            }
        ]);
        setName("");
        setOpen(false);
    };
    return (
        <Input
            autoFocus
            value={name}
            placeholder={t("comparison.competitor")}
            aria-label={t("comparison.competitorSName")}
            className="w-40"
            onChange={(event) => setName(event.target.value)}
            onBlur={add}
            onKeyDown={(event) => {
                if (event.key === "Enter") add();
                if (event.key === "Escape") setOpen(false);
            }}
        />
    );
}

function AddCriterion({ doc }: { doc: Y.Doc }) {
    const t = useTranslations("office");
    const [name, setName] = useState("");
    const [kind, setKind] = useState<core.CriterionKind>("rating");
    const add = (): void => {
        const parsed = core.criterionSchema.safeParse({ name, kind });
        if (!parsed.success) return;
        doc.getArray<core.Criterion>(CRITERIA).push([
            {
                id: randomUuid(),
                name: parsed.data.name,
                kind: parsed.data.kind,
                note: parsed.data.note,
                weight: parsed.data.weight
            }
        ]);
        setName("");
    };
    return (
        <div className="flex flex-wrap items-center gap-2">
            <Input
                value={name}
                placeholder={t("comparison.whatToCompareOn")}
                aria-label={t("comparison.whatToCompareOn")}
                className="w-56"
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => event.key === "Enter" && add()}
            />
            <Select
                value={kind}
                aria-label={t("comparison.whatKindOfAnswer")}
                className="w-40"
                onValueChange={(next) => setKind(next as core.CriterionKind)}
                options={core.CRITERION_KINDS.map((one) => ({
                    value: one,
                    label: core.CRITERION_KIND_LABELS[one]
                }))}
            />
            <Button size="sm" variant="secondary" disabled={!name.trim()} onClick={add}>
                <Plus className="size-4 shrink-0" aria-hidden />
                {t("comparison.add")}
            </Button>
        </div>
    );
}

function Empty({ editable, onStart }: { editable: boolean; onStart: () => void }) {
    const t = useTranslations("office");
    return (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-6 py-12 text-center">
            <p className="text-[13px] font-medium">{t("comparison.nothingToCompareYet")}</p>
            <p className="max-w-md text-[13px] text-muted-foreground">
                {t("comparison.competitorsGoAcrossTheThings")}
            </p>
            {editable ? (
                <Button onClick={onStart}>
                    <Plus className="size-4 shrink-0" aria-hidden />
                    {t("comparison.startWithTheUsualColumns")}
                </Button>
            ) : null}
        </div>
    );
}

/** A first table rather than an empty one. Nobody starts a comparison from
 *  nothing, and these five are on every one anybody has ever made. */
function seed(doc: Y.Doc): void {
    doc.transact(() => {
        doc.getArray<core.Subject>(SUBJECTS).push([
            { id: randomUuid(), name: "Us", url: "", does: "", us: true },
            { id: randomUuid(), name: "Competitor", url: "", does: "", us: false }
        ]);
        doc.getArray<core.Criterion>(CRITERIA).push(
            [
                { name: "Price", kind: "money" as const, weight: 5 },
                { name: "The feature they lead with", kind: "text" as const, weight: 5 },
                { name: "Ease of setup", kind: "rating" as const, weight: 4 },
                { name: "Support", kind: "rating" as const, weight: 3 },
                { name: "Runs on your own machine", kind: "yesNo" as const, weight: 3 }
            ].map((one) => ({ id: randomUuid(), note: "", ...one }))
        );
    });
}

function removeSubject(doc: Y.Doc, subjectId: string): void {
    doc.transact(() => {
        const subjects = doc.getArray<core.Subject>(SUBJECTS);
        const at = subjects.toArray().findIndex((one) => one.id === subjectId);
        if (at >= 0) subjects.delete(at, 1);
        // And their answers with them, or the document keeps a column nobody can
        // see and every export grows a phantom.
        const cells = doc.getMap<core.Cell>(CELLS);
        for (const key of [...cells.keys()]) {
            if (key.startsWith(`${subjectId}::`)) cells.delete(key);
        }
    });
}

function removeCriterion(doc: Y.Doc, criterionId: string): void {
    doc.transact(() => {
        const criteria = doc.getArray<core.Criterion>(CRITERIA);
        const at = criteria.toArray().findIndex((one) => one.id === criterionId);
        if (at >= 0) criteria.delete(at, 1);
        const cells = doc.getMap<core.Cell>(CELLS);
        for (const key of [...cells.keys()]) {
            if (key.endsWith(`::${criterionId}`)) cells.delete(key);
        }
    });
}

/** A number that changes whenever the document does, so the table redraws. */
function useDocumentVersion(doc: Y.Doc): number {
    return useSyncExternalStore(
        useCallback(
            (onChange: () => void) => {
                doc.on("update", onChange);
                return () => doc.off("update", onChange);
            },
            [doc]
        ),
        () => doc.store.clients.size + Number(doc.store.pendingStructs?.update?.length ?? 0),
        () => 0
    );
}

/** A link, said as its site rather than as four hundred characters of query
 *  string. */
function sourceReads(source: string): string {
    try {
        return new URL(source).hostname.replace(/^www\./, "");
    } catch {
        return source;
    }
}
