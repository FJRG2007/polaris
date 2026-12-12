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
import { useCallback, useEffect, useMemo, useState } from "react";
import {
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
    withConfirmName
} from "@polaris/ui";
import { useStepUpGate } from "@/components/use-step-up-gate";
import { NO_SECOND_FACTOR, SecondFactorNotice } from "@/components/transfer/second-factor-notice";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { TransferKind, TransferTarget } from "@/lib/transfer/kinds";
import type { TransferPreview } from "@/lib/transfer/service";
import { DirectoryPicker, type DirectoryChoice } from "@/components/directory-picker";
import {
    bulkTransferAction,
    previewBulkTransferAction,
    previewTransferAction,
    transferAction,
    transferDestinationsAction,
    transferDirectoryAction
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
    const [choice, setChoice] = useState<DirectoryChoice | null>(null);
    const [newName, setNewName] = useState("");
    const [typed, setTyped] = useState("");
    const [selfAllowed, setSelfAllowed] = useState(false);
    const [preview, setPreview] = useState<TransferPreview | null>(null);
    const [problem, setProblem] = useState<{ message: string; code?: string } | null>(null);
    const [checking, setChecking] = useState(false);
    const [pending, setPending] = useState(false);

    useEffect(() => {
        if (!open) return;
        setChoice(null);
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
        if (!choice) return null;
        if (choice.kind === SELF) return { type: "self" };
        if (choice.kind === "org") return { type: "org", orgId: choice.id };
        // A person picked off the list: by the username the offer has always
        // named them by, or by id when they have none.
        return choice.handle
            ? { type: "person", identifier: choice.handle }
            : { type: "user", userId: choice.id };
    }, [choice]);

    // The dry run, repeated when the destination or the new name changes.
    useEffect(() => {
        setPreview(null);
        setProblem(null);
        if (!open || !target) return;
        let live = true;
        const timer = setTimeout(() => {
                setChecking(true);
                (ids && target.type !== "person" && target.type !== "user"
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
        }, 0);
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [open, kind, id, ids, target, newName]);

    const search = useCallback(
        async (query: string) => {
            const answer = await transferDirectoryAction({ kind, id, ids, query });
            return hasError(answer) ? { error: answer.error } : { results: answer.results };
        },
        [kind, id, ids]
    );

    const fixed = useMemo<DirectoryChoice[]>(
        () => (selfAllowed ? [{ kind: SELF, id: SELF, name: t("self") }] : []),
        [selfAllowed, t]
    );

    const matches = typed.trim().toLowerCase() === name.trim().toLowerCase();
    const ready = preview !== null && matches && !pending && !checking;
    const needsName = problem?.code === "nameTaken" && !ids;

    async function submit() {
        if (!target || !ready) return;
        setPending(true);
        // A move gives the thing away, so the server asks for a fresh second factor first (`lib/transfer/second-factor`).
        const answer = await gate.run(() =>
            ids && target.type !== "person" && target.type !== "user"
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
                        <DirectoryPicker
                            value={choice}
                            onChange={setChoice}
                            search={search}
                            fixed={fixed}
                            placeholder={
                                ids ? t("destinationSearch") : t("destinationPlaceholderAll")
                            }
                            aria-label={t("destination")}
                        />
                        {choice?.kind === "user" ? (
                            <p className="text-xs text-muted-foreground">{t("personHint")}</p>
                        ) : null}
                    </div>
                    {checking ? (
                        <div className="flex flex-col gap-2" aria-label={t("checking")}>
                            <Skeleton className="h-4 w-1/2" />
                            <Skeleton className="h-4 w-2/3" />
                        </div>
                    ) : null}
                    {problem?.code === NO_SECOND_FACTOR ? (
                        <SecondFactorNotice message={problem.message} />
                    ) : problem ? (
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

export type { DirectoryChoice as Choice };
