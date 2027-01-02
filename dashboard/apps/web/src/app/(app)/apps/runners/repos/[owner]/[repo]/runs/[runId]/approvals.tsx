"use client";

/** A run waiting for somebody: a deployment to review, or a first-time
 *  contributor's run from a fork. */

import { useState, useTransition } from "react";
import type { RunDetail } from "@/app/(app)/apps/runners/reads";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, ConfirmDeleteDialog, Textarea } from "@polaris/ui";
import { approveForkRunAction, reviewDeploymentAction } from "@/app/(app)/apps/runners/manage-actions";

export function Approvals({
    repo,
    runId,
    detail,
    refresh
}: {
    repo: string;
    runId: number;
    detail: RunDetail;
    refresh: () => void;
}) {
    const t = useTranslations("runners");
    const { fork, deployments, locked, deploymentsLocked } = detail;
    const [comment, setComment] = useState("");
    const [asking, setAsking] = useState<"fork" | "approve" | "reject" | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const waiting = deployments ?? [];
    if (!fork && waiting.length === 0) return null;
    const mine = waiting.filter((entry) => entry.canApprove);
    const names = mine.map((entry) => entry.environment).join(", ");

    function ask(what: "fork" | "approve" | "reject") {
        setError(null);
        setAsking(what);
    }

    function act(what: "fork" | "approve" | "reject") {
        setError(null);
        startTransition(async () => {
            const result =
                what === "fork"
                    ? await approveForkRunAction({ repo, run: runId })
                    : await reviewDeploymentAction({
                          repo,
                          run: runId,
                          environments: mine.map((entry) => entry.environmentId),
                          approve: what === "approve",
                          comment
                      });
            if (result.error) return setError(result.error);
            setAsking(null);
            refresh();
        });
    }

    const forkBlocked = fork
        ? locked
            ? t(`view.locked.${locked}`)
            : fork.machinesWouldRun
              ? t("view.approvals.forksAllowed")
              : null
        : null;

    return (
        <section className="flex flex-col gap-2 rounded-lg border border-warning-edge bg-warning-soft px-3 py-2 text-xs">
            {fork ? (
                <>
                    <p>{t("view.approvals.outside", { fork: fork.from })}</p>
                    <Button size="sm" className="self-start" disabled={forkBlocked !== null} onClick={() => ask("fork")}>
                        {t("view.approvals.approveRun")}
                    </Button>
                    {forkBlocked ? <p className="text-muted-foreground">{forkBlocked}</p> : null}
                </>
            ) : null}
            {waiting.length > 0 ? (
                <>
                    <p>
                        {t("view.approvals.deployment", {
                            names: waiting.map((entry) => entry.environment).join(", ")
                        })}
                    </p>
                    {deploymentsLocked ? (
                        <p className="text-muted-foreground">{t(`view.locked.${deploymentsLocked}`)}</p>
                    ) : mine.length === 0 ? (
                        <p className="text-muted-foreground">{t("view.approvals.notReviewer")}</p>
                    ) : null}
                    <Textarea
                        aria-label={t("view.approvals.comment")}
                        placeholder={t("view.approvals.comment")}
                        maxLength={1000}
                        value={comment}
                        onChange={(event) => setComment(event.target.value)}
                    />
                    <div className="flex gap-1">
                        {(["approve", "reject"] as const).map((what) => (
                            <Button
                                key={what}
                                size="sm"
                                variant={what === "reject" ? "danger" : "primary"}
                                disabled={deploymentsLocked !== null || mine.length === 0}
                                onClick={() => ask(what)}
                            >
                                {t(`view.approvals.${what}`)}
                            </Button>
                        ))}
                    </div>
                </>
            ) : null}
            {asking ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setAsking(null))}
                    name={`#${detail.run.number}`}
                    kind={t("view.actions.kind")}
                    requireTyping={false}
                    title={t(asking === "fork" ? "view.approvals.approveRun" : `view.approvals.${asking}`)}
                    question={
                        asking === "fork"
                            ? t("view.approvals.confirmFork", { fork: fork?.from ?? "" })
                            : t(asking === "approve" ? "view.approvals.confirmApprove" : "view.approvals.confirmReject", {
                                  names
                              })
                    }
                    confirmLabel={t(asking === "fork" ? "view.approvals.approveRun" : `view.approvals.${asking}`)}
                    pendingLabel={t(asking === "fork" ? "view.approvals.approveRun" : `view.approvals.${asking}`)}
                    pending={pending}
                    error={error}
                    onConfirm={() => act(asking)}
                />
            ) : null}
        </section>
    );
}
