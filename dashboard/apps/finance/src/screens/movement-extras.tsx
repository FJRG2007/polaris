"use client";

/**
 * A movement's menu and what it opens: flag it to look at again (with why),
 * split it across categories, pair it with its other leg as a transfer (or
 * take a transfer apart), and the Polaris notes linked to it - write one
 * from here or link one that exists. The parts of a split must add up to the
 * movement before Save is offered; a split can be put back together.
 */

import Link from "next/link";
import * as act from "../actions/payments";
import { parseCents } from "../model/money";
import { splitAddsUp } from "../model/payments";
import { hostUi } from "@polaris/app-host/client";
import { listCategoriesAction, pairCandidatesAction, pairTransferAction } from "../actions/books";
import { useCallback, useEffect, useState } from "react";
import { Field, FormDialog, RowsSkeleton } from "./parts";
import { flagInput, noteCreateInput } from "../model/schemas";
import { MoreHorizontal, NotebookPen, Plus, X } from "lucide-react";
import { unwrap, useFinanceRead, useFinanceT, useMoney } from "./i18n";
import type { CategoryView, LinkedNoteView, MovementDetailView, MovementView } from "../model/views";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Input, Select, Textarea, useToast } from "@polaris/ui";

export type MovementExtra = { kind: "flag"; movement: MovementView } | { kind: "split"; movement: MovementView } | { kind: "notes"; movement: MovementView } | { kind: "pair"; movement: MovementView };

const NONE = "none";

export function MovementMenu(props: { movement: MovementView; onExtra: (extra: MovementExtra) => void; onUnflag: () => void; onUnpair: () => void; onRemove: () => void }) {
    const t = useFinanceT();
    const { movement } = props;
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" aria-label={t("movements.more", { name: movement.concept })}>
                    <MoreHorizontal className="size-4 shrink-0" aria-hidden />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
                {movement.flagged ? (
                    <DropdownMenuItem onSelect={props.onUnflag}>{t("flag.remove")}</DropdownMenuItem>
                ) : (
                    <DropdownMenuItem onSelect={() => props.onExtra({ kind: "flag", movement })}>{t("flag.add")}</DropdownMenuItem>
                )}
                {movement.type !== "transfer" && !movement.refunded ? (
                    <DropdownMenuItem onSelect={() => props.onExtra({ kind: "split", movement })}>{movement.splitParts > 0 || movement.splitOf ? t("split.view") : t("split.open")}</DropdownMenuItem>
                ) : null}
                {movement.transferGroup ? (
                    <DropdownMenuItem onSelect={props.onUnpair}>{t("transfers.unpair")}</DropdownMenuItem>
                ) : movement.accountId && !movement.refunded && !movement.splitOf ? (
                    <DropdownMenuItem onSelect={() => props.onExtra({ kind: "pair", movement })}>{t("transfers.pair")}</DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onSelect={() => props.onExtra({ kind: "notes", movement })}>{t("notes.open")}</DropdownMenuItem>
                <DropdownMenuItem onSelect={props.onRemove} className="text-destructive" aria-label={t("movements.removeNamed", { name: movement.concept })}>
                    {t("actions.remove")}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

export function MovementExtraDialog({ extra, onClose, onChanged }: { extra: MovementExtra; onClose: () => void; onChanged: (patch: Partial<MovementView> | null) => void }) {
    if (extra.kind === "flag") return <FlagDialog movement={extra.movement} onClose={onClose} onChanged={onChanged} />;
    if (extra.kind === "split") return <SplitDialog movement={extra.movement} onClose={onClose} onChanged={() => onChanged(null)} />;
    if (extra.kind === "pair") return <PairDialog movement={extra.movement} onClose={onClose} onChanged={() => onChanged(null)} />;
    return <NotesDialog movement={extra.movement} onClose={onClose} />;
}

/**
 * Pairs a movement with its other leg by hand: the movements on the shelf's
 * other accounts going the other way within ten days, the same amount first.
 * Picking one and saving makes both one transfer.
 */
function PairDialog({ movement, onClose, onChanged }: { movement: MovementView; onClose: () => void; onChanged: () => void }) {
    const t = useFinanceT();
    const money = useMoney();
    const format = hostUi.displayFormat.useDisplayFormat();
    const read = useCallback(async () => (await unwrap(() => pairCandidatesAction({ movementId: movement.id }), t("errors.readFailed"))).candidates, [movement.id, t]);
    const candidates = useFinanceRead<MovementView[]>(`pair:${movement.id}`, read);
    const [chosen, setChosen] = useState<string | null>(null);
    return (
        <FormDialog
            title={t("transfers.pairTitle", { name: movement.concept })}
            ready={chosen !== null}
            onClose={onClose}
            submitLabel={t("transfers.pair")}
            submit={async () => {
                if (!chosen) return;
                await unwrap(() => pairTransferAction({ firstId: movement.id, secondId: chosen }), t("errors.saveFailed"));
                onChanged();
            }}
        >
            <p className="text-sm text-muted-foreground">{t("transfers.pairHint")}</p>
            {candidates.data === null ? (
                candidates.error ? <p className="text-sm text-destructive">{candidates.error}</p> : <RowsSkeleton rows={3} />
            ) : candidates.data.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("transfers.noCandidates")}</p>
            ) : (
                <ul className="flex max-h-80 flex-col divide-y overflow-y-auto rounded-lg border text-sm" role="radiogroup" aria-label={t("transfers.otherLeg")}>
                    {candidates.data.map((one) => (
                        <li key={one.id}>
                            <button
                                type="button"
                                role="radio"
                                aria-checked={chosen === one.id}
                                onClick={() => setChosen(one.id)}
                                className={`flex w-full min-w-0 items-center gap-2 px-3 py-2 text-start hover:bg-muted ${chosen === one.id ? "bg-muted font-medium" : ""}`}
                            >
                                <span className="w-20 shrink-0 text-xs tabular-nums text-muted-foreground">{format.date(`${one.date}T12:00:00Z`)}</span>
                                <span className="flex min-w-0 flex-1 flex-col">
                                    <span className="truncate" title={one.concept}>{one.concept}</span>
                                    <span className="truncate text-xs text-muted-foreground" title={one.accountName}>{one.accountName}</span>
                                </span>
                                <span className="shrink-0 tabular-nums">{money(one.amountCents, one.currency)}</span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </FormDialog>
    );
}

function FlagDialog({ movement, onClose, onChanged }: { movement: MovementView; onClose: () => void; onChanged: (patch: Partial<MovementView> | null) => void }) {
    const t = useFinanceT();
    const [note, setNote] = useState("");
    const parsed = flagInput.safeParse({ id: movement.id, flagged: true, note });
    return (
        <FormDialog
            title={t("flag.title", { name: movement.concept })}
            ready={parsed.success}
            onClose={onClose}
            submitLabel={t("flag.add")}
            submit={async () => {
                if (!parsed.success) return;
                onChanged({ flagged: true, flagNote: parsed.data.note });
                try {
                    await unwrap(() => act.setFlagAction(parsed.data), t("errors.saveFailed"));
                } catch (caught) {
                    onChanged({ flagged: false, flagNote: "" });
                    throw caught;
                }
            }}
        >
            <Field label={t("flag.why")}>
                <Input value={note} onChange={(event) => setNote(event.target.value)} maxLength={300} autoFocus placeholder={t("flag.placeholder")} />
            </Field>
        </FormDialog>
    );
}

interface Part {
    readonly key: number;
    amount: string;
    categoryId: string;
    concept: string;
}

function SplitDialog({ movement, onClose, onChanged }: { movement: MovementView; onClose: () => void; onChanged: () => void }) {
    const t = useFinanceT();
    const money = useMoney();
    const split = movement.splitParts > 0 || movement.splitOf !== null;
    const readCategories = useCallback(async () => (await unwrap(() => listCategoriesAction(), t("errors.readFailed"))).categories, [t]);
    const categories = useFinanceRead<CategoryView[]>("categories", readCategories);
    const readDetail = useCallback(async () => (split ? (await unwrap(() => act.movementDetailAction({ movementId: movement.id }), t("errors.readFailed"))).detail : null), [split, movement.id, t]);
    const detail = useFinanceRead<MovementDetailView | null>(`movement:${movement.id}`, readDetail);
    const [parts, setParts] = useState<Part[]>(() => [
        { key: 1, amount: (movement.amountCents / 100).toFixed(2), categoryId: movement.categoryId ?? NONE, concept: "" },
        { key: 2, amount: "", categoryId: NONE, concept: "" }
    ]);
    const [busy, setBusy] = useState(false);
    const centsOf = (part: Part) => (part.amount ? parseCents(part.amount) : null);
    const values = parts.map((part) => ({ amountCents: Math.abs(centsOf(part) ?? Number.NaN), categoryId: part.categoryId === NONE ? null : part.categoryId, concept: part.concept.trim() }));
    const total = values.reduce((sum, part) => sum + (Number.isFinite(part.amountCents) ? part.amountCents : 0), 0);
    const ready = splitAddsUp(movement.amountCents, values);
    const update = (key: number, change: Partial<Part>) => setParts((all) => all.map((part) => (part.key === key ? { ...part, ...change } : part)));
    const categoryOptions = [{ value: NONE, label: t("movements.uncategorized") }, ...(categories.data ?? []).map((one) => ({ value: one.id, label: one.name }))];

    if (split) {
        return (
            <FormDialog
                title={t("split.title", { name: movement.concept })}
                ready={!busy}
                onClose={onClose}
                submitLabel={t("split.undo")}
                submit={async () => {
                    setBusy(true);
                    try {
                        await unwrap(() => act.unsplitMovementAction({ movementId: movement.id }), t("errors.saveFailed"));
                        onChanged();
                    } finally {
                        setBusy(false);
                    }
                }}
            >
                <p className="text-sm text-muted-foreground">{t("split.undoHint")}</p>
                {detail.data === null ? (
                    <RowsSkeleton rows={2} />
                ) : (
                    <ul className="flex flex-col divide-y rounded-lg border text-sm">
                        {(detail.data?.parts ?? []).map((part) => (
                            <li key={part.id} className="flex min-w-0 items-center gap-2 px-3 py-2">
                                <span className="min-w-0 flex-1 truncate" title={part.concept}>{part.concept}</span>
                                <span className="min-w-0 max-w-[10rem] truncate text-xs text-muted-foreground" title={part.categoryName}>{part.categoryName || t("movements.uncategorized")}</span>
                                <span className="shrink-0 tabular-nums">{money(part.amountCents, part.currency)}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </FormDialog>
        );
    }

    return (
        <FormDialog
            title={t("split.title", { name: movement.concept })}
            ready={ready}
            onClose={onClose}
            submitLabel={t("split.save")}
            submit={async () => {
                await unwrap(() => act.splitMovementAction({ movementId: movement.id, parts: values }), t("errors.saveFailed"));
                onChanged();
            }}
        >
            <ul className="flex flex-col gap-3">
                {parts.map((part, index) => (
                    <li key={part.key} className="flex min-w-0 flex-col gap-2 rounded-lg border p-2">
                        <div className="flex min-w-0 items-end gap-2">
                            <Field label={t("split.part", { number: index + 1 })} error={part.amount && centsOf(part) === null ? t("errors.amount") : null}>
                                <Input value={part.amount} onChange={(event) => update(part.key, { amount: event.target.value })} inputMode="decimal" className="w-28" />
                            </Field>
                            <div className="min-w-0 flex-1">
                                <Field label={t("movements.category")}>
                                    <Select value={part.categoryId} onValueChange={(value) => update(part.key, { categoryId: value })} options={categoryOptions} />
                                </Field>
                            </div>
                            {parts.length > 2 ? (
                                <Button type="button" variant="ghost" size="sm" aria-label={t("split.removePart", { number: index + 1 })} onClick={() => setParts((all) => all.filter((one) => one.key !== part.key))}>
                                    <X className="size-4 shrink-0" aria-hidden />
                                </Button>
                            ) : null}
                        </div>
                        <Input value={part.concept} onChange={(event) => update(part.key, { concept: event.target.value })} maxLength={300} placeholder={movement.concept} aria-label={t("movements.concept")} />
                    </li>
                ))}
            </ul>
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                {parts.length < 20 ? (
                    <Button type="button" variant="outline" size="sm" onClick={() => setParts((all) => [...all, { key: Math.max(...all.map((one) => one.key)) + 1, amount: "", categoryId: NONE, concept: "" }])}>
                        <Plus className="size-4 shrink-0" aria-hidden />
                        {t("split.addPart")}
                    </Button>
                ) : null}
                <span className={`ms-auto tabular-nums ${total === movement.amountCents ? "text-muted-foreground" : "text-destructive"}`} role="status">
                    {total === movement.amountCents ? t("split.addsUp") : t("split.leftToSplit", { amount: money(movement.amountCents - total, movement.currency) })}
                </span>
            </div>
        </FormDialog>
    );
}

function NotesDialog({ movement, onClose }: { movement: MovementView; onClose: () => void }) {
    const t = useFinanceT();
    const money = useMoney();
    const toast = useToast();
    const format = hostUi.displayFormat.useDisplayFormat();
    const readDetail = useCallback(async () => (await unwrap(() => act.movementDetailAction({ movementId: movement.id }), t("errors.readFailed"))).detail, [movement.id, t]);
    const detail = useFinanceRead<MovementDetailView>(`movement:${movement.id}`, readDetail);
    const [query, setQuery] = useState("");
    const [found, setFound] = useState<LinkedNoteView[] | null>(null);
    const [writing, setWriting] = useState(false);
    const [title, setTitle] = useState(movement.concept.slice(0, 200));
    const [body, setBody] = useState(() => `${format.date(`${movement.date}T12:00:00Z`)} - ${money(movement.amountCents, movement.currency)}\n\n`);
    const linked = detail.data?.notes ?? [];

    useEffect(() => {
        if (!detail.data?.notesAvailable) return;
        let current = true;
        const timer = setTimeout(() => {
            unwrap(() => act.searchNotesAction({ query }), t("errors.readFailed")).then(
                (answer) => current && setFound(answer.notes),
                () => current && setFound([])
            );
        }, 250);
        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [query, detail.data?.notesAvailable, t]);

    /** Changes the linked list at once, and puts it back if the server refuses. */
    const change = async (next: readonly LinkedNoteView[], call: () => Promise<{ ok: boolean }>) => {
        const before = detail.data;
        if (before) detail.replace({ ...before, notes: next });
        try {
            await unwrap(call, t("errors.saveFailed"));
        } catch (caught) {
            if (before) detail.replace(before);
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    const create = noteCreateInput.safeParse({ movementId: movement.id, title, body });

    return (
        <FormDialog
            title={t("notes.title", { name: movement.concept })}
            ready={!writing || create.success}
            onClose={onClose}
            submitLabel={writing ? t("notes.write") : t("payments.close")}
            submit={async () => {
                if (!writing || !create.success) return;
                const { note } = await unwrap(() => act.createNoteAction(create.data), t("errors.saveFailed"));
                toast.show({ title: t("notes.written", { name: note.title }) });
            }}
        >
            {detail.data === null ? (
                <RowsSkeleton rows={2} />
            ) : !detail.data.notesAvailable ? (
                <p className="text-sm text-muted-foreground">{t("notes.unavailable")}</p>
            ) : writing ? (
                <>
                    <Field label={t("notes.noteTitle")} required>
                        <Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} autoFocus />
                    </Field>
                    <Field label={t("notes.body")}>
                        <Textarea value={body} onChange={(event) => setBody(event.target.value)} rows={6} maxLength={20_000} />
                    </Field>
                </>
            ) : (
                <>
                    {linked.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t("notes.none")}</p>
                    ) : (
                        <ul className="flex flex-col divide-y rounded-lg border text-sm">
                            {linked.map((note) => (
                                <li key={note.id} className="flex min-w-0 items-center gap-2 px-3 py-2">
                                    <Link href={`/notes?note=${encodeURIComponent(note.id)}`} className="flex min-w-0 flex-1 flex-col hover:underline">
                                        <span className="truncate font-medium" title={note.title}>{note.title || t("notes.untitled")}</span>
                                        {note.excerpt ? <span className="truncate text-xs text-muted-foreground">{note.excerpt}</span> : null}
                                    </Link>
                                    <Button type="button" variant="ghost" size="sm" aria-label={t("notes.unlink", { name: note.title })} onClick={() => void change(linked.filter((one) => one.id !== note.id), () => act.unlinkNoteAction({ movementId: movement.id, noteId: note.id }))}>
                                        <X className="size-4 shrink-0" aria-hidden />
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    )}
                    <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setWriting(true)}>
                        <NotebookPen className="size-4 shrink-0" aria-hidden />
                        {t("notes.write")}
                    </Button>
                    <Field label={t("notes.link")}>
                        <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("notes.search")} maxLength={120} />
                    </Field>
                    {found === null ? (
                        <RowsSkeleton rows={2} />
                    ) : (
                        <ul className="flex max-h-48 flex-col divide-y overflow-y-auto rounded-lg border text-sm">
                            {found.filter((note) => !linked.some((one) => one.id === note.id)).length === 0 ? (
                                <li className="px-3 py-2 text-muted-foreground">{t("notes.noMatch")}</li>
                            ) : (
                                found
                                    .filter((note) => !linked.some((one) => one.id === note.id))
                                    .map((note) => (
                                        <li key={note.id}>
                                            <button type="button" className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-start hover:bg-muted" onClick={() => void change([...linked, note], () => act.linkNoteAction({ movementId: movement.id, noteId: note.id }))}>
                                                <span className="min-w-0 flex-1 truncate" title={note.title}>{note.title || t("notes.untitled")}</span>
                                                <Plus className="size-4 shrink-0" aria-hidden />
                                            </button>
                                        </li>
                                    ))
                            )}
                        </ul>
                    )}
                </>
            )}
        </FormDialog>
    );
}
