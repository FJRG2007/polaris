"use client";

/**
 * Merge a stack through one pull request: the exact list is shown first and the
 * merge is of that list and nothing else. What does not read as one straight
 * chain is refused with the reason, and a merge that stops says where.
 */

import { Loader2 } from "lucide-react";
import { runAction } from "@/lib/run-action";
import { useEffect, useState, useTransition } from "react";
import type { StackView } from "@/lib/agents/pull-stack-service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { mergeSessionStackAction, sessionStackAction } from "./actions";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Select,
    Skeleton
} from "@polaris/ui";

type MergeMethod = "squash" | "merge" | "rebase";

export function SessionStackDialog({
    sessionId,
    number,
    onClose,
    onChanged
}: {
    sessionId: string;
    number: number;
    onClose: () => void;
    /** Something may have changed on the host. */
    onChanged: () => void;
}) {
    const t = useTranslations("agents");
    const tcommon = useTranslations("common");
    const [view, setView] = useState<StackView | null>(null);
    const [method, setMethod] = useState<MergeMethod>("merge");
    const [error, setError] = useState<string | null>(null);
    const [outcome, setOutcome] = useState<string | null>(null);
    const [busy, startTransition] = useTransition();

    useEffect(() => {
        let live = true;
        void runAction(() => sessionStackAction(sessionId), setError).then((result) => {
            if (!live || !result) return;
            if (result.error) setError(result.error);
            else setView(result.view ?? null);
        });
        return () => {
            live = false;
        };
    }, [sessionId]);

    const plan = view?.plan;
    const chain = plan?.ok ? plan.chain : [];
    const refusal =
        plan && !plan.ok
            ? t(`session.pr.stack.refusals.${plan.reason}`, {
                  number: plan.number,
                  branch: plan.branch ?? ""
              })
            : null;

    const merge = () =>
        startTransition(async () => {
            setError(null);
            const result = await runAction(
                () =>
                    mergeSessionStackAction({
                        sessionId,
                        method,
                        pulls: chain.map(({ number, headSha }) => ({ number, headSha }))
                    }),
                setError
            );
            if (!result) return;
            if (result.error) setError(result.error);
            else setOutcome(result.said ?? "");
            onChanged();
        });

    return (
        <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("session.pr.stack.title", { number })}</DialogTitle>
                    <DialogDescription>
                        {view
                            ? t("session.pr.stack.description", { trunk: view.trunk })
                            : t("session.pr.stack.reading")}
                    </DialogDescription>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    {!view && !error ? <Skeleton className="h-16 w-full" /> : null}
                    {chain.length ? (
                        <ol className="flex max-h-64 min-w-0 flex-col gap-1 overflow-y-auto overscroll-contain text-sm">
                            {chain.map((link, index) => (
                                <li key={link.number} className="min-w-0 break-words">
                                    <span className="text-muted-foreground">
                                        {index + 1}. #{link.number}
                                    </span>{" "}
                                    {link.title}
                                </li>
                            ))}
                        </ol>
                    ) : null}
                    {chain.length && outcome === null ? (
                        <div className="space-y-1">
                            <label className="text-sm font-medium">
                                {t("session.merge.method")}
                            </label>
                            <Select
                                value={method}
                                onValueChange={(next) => setMethod(next as MergeMethod)}
                                options={(["merge", "squash", "rebase"] as const).map((value) => ({
                                    value,
                                    label: t(`session.merge.methods.${value}`)
                                }))}
                            />
                            {method === "merge" ? null : (
                                <p className="text-xs text-muted-foreground">
                                    {t("session.pr.stack.rewrites")}
                                </p>
                            )}
                        </div>
                    ) : null}
                    {refusal ? <p className="text-sm text-muted-foreground">{refusal}</p> : null}
                    {outcome ? (
                        <p role="status" className="text-sm">
                            {outcome}
                        </p>
                    ) : null}
                    {error ? (
                        <p role="alert" className="text-sm text-danger-ink">
                            {error}
                        </p>
                    ) : null}
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose} disabled={busy}>
                        {outcome === null ? tcommon("actions.cancel") : tcommon("actions.close")}
                    </Button>
                    {outcome === null ? (
                        <Button onClick={merge} disabled={busy || chain.length === 0}>
                            {busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : null}
                            {busy
                                ? t("session.merge.merging")
                                : t("session.pr.stack.submit", { count: chain.length })}
                        </Button>
                    ) : null}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
