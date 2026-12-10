"use client";

/**
 * The one dialog that hands something owned to another owner: the account's own
 * shelf, an organization, or another person (who gets an offer). Used by every
 * kind of resource - the caller passes the kind, the id and the name.
 *
 * The reader picks where it goes, sees what moves with it and what is left
 * behind (the server's dry run), and types the name to confirm. A name already
 * taken there asks for a new one. Nothing here decides permission: the server
 * checks both sides, and the Transfer button is hidden or disabled by whoever
 * mounts this from the same answer.
 */

import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    AsyncSelect,
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    Skeleton,
    useToast,
    type AsyncLoad,
    withConfirmName
} from "@polaris/ui";
import { useStepUpGate } from "@/components/use-step-up-gate";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { TransferKind, TransferTarget } from "@/lib/transfer/kinds";
import type { DestinationChoice, TransferPreview } from "@/lib/transfer/service";
import {
    bulkTransferAction,
    previewBulkTransferAction,
    previewTransferAction,
    transferAction,
    transferDestinationsAction
} from "@/app/(app)/transfer-actions";

export interface TransferDialogProps {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly kind: TransferKind;
    readonly id: string;
    /**
     * A selection of things of this kind, moved together (all or none) to the
     * account's own shelf or an organization, never to another person. `id` is
     * then the first of them; `name` reads as the selection ("12 computers").
     */
    readonly ids?: readonly string[];
    /** The resource's own name: shown, and typed to confirm. */
    readonly name: string;
    /** Called after it moved or the offer went out, so the screen can reload. */
    readonly onDone?: () => void;
}

const SELF = "self";
const PERSON = "person";
const ORG_PREFIX = "org:";
const PERSON_DELAY_MS = 450;
const MIN_PERSON = 2;

type Choice =
    | DestinationChoice
    | { readonly type: typeof PERSON; readonly id: string; readonly name: string };

function hasError(value: unknown): value is { error: string; code?: string } {
    return typeof value === "object" && value !== null && "error" in value;
}

export function TransferDialog({
    open,
    onOpenChange,
    kind,
    id,
    ids,
    name,
    onDone
}: TransferDialogProps) {
    const t = useTranslations("ownership");
    const toast = useToast();
    const gate = useStepUpGate("ownership-transfer");
    const router = useRouter();
    const [choice, setChoice] = useState<string | null>(null);
    const [person, setPerson] = useState("");
    const [newName, setNewName] = useState("");
    const [typed, setTyped] = useState("");
    const [selfAllowed, setSelfAllowed] = useState(false);
    const [preview, setPreview] = useState<TransferPreview | null>(null);
    const [problem, setProblem] = useState<{ message: string; code?: string } | null>(null);
    const [checking, setChecking] = useState(false);
    const [pending, setPending] = useState(false);
    const labels = useRef(new Map<string, string>());

    useEffect(() => {
        if (!open) return;
        setChoice(null);
        setPerson("");
        setNewName("");
        setTyped("");
        setPreview(null);
        setProblem(null);
        let live = true;
        transferDestinationsAction({ kind, id, ids, query: "" }).then((answer) => {
            if (live && !hasError(answer)) setSelfAllowed(answer.self);
        });
        return () => {
            live = false;
        };
    }, [open, kind, id, ids]);

    const target = useMemo<TransferTarget | null>(() => {
        if (choice === SELF) return { type: "self" };
        if (choice === PERSON)
            return person.trim().length >= MIN_PERSON
                ? { type: "person", identifier: person.trim() }
                : null;
        if (choice?.startsWith(ORG_PREFIX))
            return { type: "org", orgId: choice.slice(ORG_PREFIX.length) };
        return null;
    }, [choice, person]);

    // The dry run, repeated when the destination or the new name changes. A
    // typed person waits for a pause so each keystroke is not a lookup.
    useEffect(() => {
        setPreview(null);
        setProblem(null);
        if (!open || !target) return;
        let live = true;
        const timer = setTimeout(
            () => {
                setChecking(true);
                (ids && target.type !== "person"
                    ? previewBulkTransferAction({ kind, ids, target })
                    : previewTransferAction({ kind, id, target, newName: newName.trim() || null })
                )
                    .then((answer) => {
                        if (!live) return;
                        if (hasError(answer))
                            setProblem({ message: answer.error, code: answer.code });
                        else setPreview(answer);
                    })
                    .finally(() => live && setChecking(false));
            },
            target.type === "person" ? PERSON_DELAY_MS : 0
        );
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [open, kind, id, ids, target, newName]);

    const load = useCallback<AsyncLoad<DestinationChoice>>(
        async ({ query }) => {
            const answer = await transferDestinationsAction({ kind, id, ids, query });
            if (hasError(answer)) return { items: [], next: null };
            for (const org of answer.orgs) labels.current.set(`${ORG_PREFIX}${org.id}`, org.name);
            return { items: answer.orgs, next: null };
        },
        [kind, id, ids]
    );

    const fixed = useMemo(
        () => [
            ...(selfAllowed ? [{ value: SELF, label: t("self") }] : []),
            // An offer stands for one thing, so a selection goes only to a shelf.
            ...(ids ? [] : [{ value: PERSON, label: t("person") }])
        ],
        [selfAllowed, ids, t]
    );

    const matches = typed.trim().toLowerCase() === name.trim().toLowerCase();
    const ready = preview !== null && matches && !pending && !checking;
    const needsName = problem?.code === "nameTaken" && !ids;

    async function submit() {
        if (!target || !ready) return;
        setPending(true);
        // A move gives the thing away, so the server asks for a fresh proof first (`ownership-transfer`).
        const answer = await gate.run(() =>
            ids && target.type !== "person"
                ? bulkTransferAction({ kind, ids, target })
                : transferAction({ kind, id, target, newName: newName.trim() || null })
        );
        setPending(false);
        if (answer === null) return;
        if (hasError(answer)) {
            setProblem({ message: answer.error, code: answer.code });
            return;
        }
        toast.show({
            title:
                answer.status === "offered" ? t("doneOffer", { to: answer.to ?? "" }) : t("doneNow")
        });
        onOpenChange(false);
        onDone?.();
        router.refresh();
    }

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (!next) gate.cancel();
                onOpenChange(next);
            }}
        >
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle className="min-w-0 break-words">
                        {t("title", { name })}
                    </DialogTitle>
                    <DialogDescription>{t("description")}</DialogDescription>
                </DialogHeader>
                {gate.pending ? gate.panel : null}
                <div className={cn("flex flex-col gap-4", gate.pending && "hidden")}>
                    <div className="flex flex-col gap-1.5">
                        <span className="text-sm font-medium">{t("destination")}</span>
                        <AsyncSelect<DestinationChoice>
                            value={choice}
                            selectedLabel={
                                choice
                                    ? (fixed.find((option) => option.value === choice)?.label ??
                                      labels.current.get(choice))
                                    : undefined
                            }
                            onValueChange={(value) =>
                                setChoice(
                                    value === SELF || value === PERSON
                                        ? value
                                        : `${ORG_PREFIX}${value}`
                                )
                            }
                            load={load}
                            cacheKey={`transfer-${kind}-${id}`}
                            itemValue={(item) => item.id}
                            itemLabel={(item) => item.name}
                            fixed={fixed}
                            placeholder={t("destinationPlaceholder")}
                            searchPlaceholder={t("destinationSearch")}
                            emptyText={t("destinationEmpty")}
                            aria-label={t("destination")}
                            className="h-9 min-w-0"
                        />
                    </div>
                    {choice === PERSON ? (
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="transfer-person" className="text-sm font-medium">
                                {t("personLabel")}
                            </label>
                            <Input
                                id="transfer-person"
                                value={person}
                                onChange={(event) => setPerson(event.target.value)}
                                autoComplete="off"
                            />
                            <p className="text-xs text-muted-foreground">{t("personHint")}</p>
                        </div>
                    ) : null}
                    {checking ? (
                        <div className="flex flex-col gap-2" aria-label={t("checking")}>
                            <Skeleton className="h-4 w-1/2" />
                            <Skeleton className="h-4 w-2/3" />
                        </div>
                    ) : null}
                    {problem ? (
                        <p role="alert" className="min-w-0 break-words text-sm text-danger">
                            {problem.message}
                        </p>
                    ) : null}
                    {needsName ? (
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="transfer-name" className="text-sm font-medium">
                                {t("newName")}
                            </label>
                            <Input
                                id="transfer-name"
                                value={newName}
                                onChange={(event) => setNewName(event.target.value)}
                                maxLength={120}
                            />
                            <p className="text-xs text-muted-foreground">{t("newNameHint")}</p>
                        </div>
                    ) : null}
                    {preview ? <Impact preview={preview} /> : null}
                    {preview ? (
                        <div className="flex flex-col gap-1.5">
                            <label
                                htmlFor="transfer-confirm"
                                className="min-w-0 break-words text-sm"
                            >
                                {withConfirmName(
                                    (shown) => t("confirmLabel", { name: shown }),
                                    name
                                )}
                            </label>
                            <Input
                                id="transfer-confirm"
                                value={typed}
                                onChange={(event) => setTyped(event.target.value)}
                                autoComplete="off"
                            />
                        </div>
                    ) : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                            {t("cancel")}
                        </Button>
                        <Button type="button" disabled={!ready} onClick={submit}>
                            {pending ? <Loader2 className="size-4 animate-spin" /> : null}
                            {preview?.mode === "offer" ? t("submitOffer") : t("submitNow")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/** What moves with it and what is left behind. */
function Impact({ preview }: { preview: TransferPreview }) {
    const t = useTranslations("ownership");
    const { moves, drops } = preview.impact;
    const word = (key: string) => t(`items.${key}` as "items.tasks");
    return (
        <div className="flex min-w-0 flex-col gap-3 text-sm">
            <section className="flex flex-col gap-1">
                <h3 className="font-medium">{t("moves")}</h3>
                {moves.length === 0 ? (
                    <p className="text-muted-foreground">{t("nothingMoves")}</p>
                ) : (
                    <ul className="flex flex-col gap-0.5">
                        {moves.map((line) => (
                            <li key={line.key} className="flex min-w-0 justify-between gap-3">
                                <span className="min-w-0 truncate">{word(line.key)}</span>
                                <span className="shrink-0 tabular-nums text-muted-foreground">
                                    {line.count}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>
            {drops.length > 0 ? (
                <section className="flex flex-col gap-1">
                    <h3 className="font-medium">{t("drops")}</h3>
                    <ul className="flex flex-col gap-0.5">
                        {drops.map((line) => (
                            <li key={line.key} className="flex min-w-0 justify-between gap-3">
                                <span className="min-w-0 truncate">{word(line.key)}</span>
                                <span className="shrink-0 tabular-nums text-muted-foreground">
                                    {line.count}
                                </span>
                            </li>
                        ))}
                    </ul>
                </section>
            ) : null}
        </div>
    );
}

export type { Choice };
