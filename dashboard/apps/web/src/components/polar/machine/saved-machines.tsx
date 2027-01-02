"use client";

/**
 * Keeping a session's machine under a name, starting or going back from one,
 * and carrying the session on in several copies.
 */

import { useDisplayFormat } from "@/components/display-format";
import * as ui from "@polaris/ui";
import * as core from "@polaris/core";
import { useCallback, useEffect, useState } from "react";
import { Copy, RotateCcw, Save, Trash2 } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { MACHINE_PATH, useMachineAction } from "./machine-section";
import type { SavedMachineView } from "@/lib/agents/machine/saved";
import { postLifecycle, readLifecycle } from "@/components/polar/session-lifecycle/lifecycle-client";

const TOUCH = "[@media(pointer:coarse)]:h-11";
const LOOK_MS = 5_000;

export function SavedMachines({ sessionId }: { sessionId: string }) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState<"saved" | "copies" | null>(null);
    return (
        <>
            <ui.Button variant="outline" size="sm" className={TOUCH} onClick={() => setOpen("saved")}>
                <Save className="size-4" aria-hidden />
                {t("machine.saved.open")}
            </ui.Button>
            <ui.Button variant="outline" size="sm" className={TOUCH} onClick={() => setOpen("copies")}>
                <Copy className="size-4" aria-hidden />
                {t("machine.copies.open")}
            </ui.Button>
            <ui.Dialog open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
                <ui.DialogContent>
                    {open === "saved" ? <SavedList sessionId={sessionId} /> : null}
                    {open === "copies" ? <Copies sessionId={sessionId} onDone={() => setOpen(null)} /> : null}
                </ui.DialogContent>
            </ui.Dialog>
        </>
    );
}

function SavedList({ sessionId }: { sessionId: string }) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const [list, setList] = useState<SavedMachineView[] | null>(null);
    const [error, setError] = useState("");
    const [name, setName] = useState("");
    const [asking, setAsking] = useState<{ kind: "restore" | "forget"; entry: SavedMachineView } | null>(null);
    const [starting, setStarting] = useState("");
    const refresh = useCallback(async () => {
        try {
            const answer = await readLifecycle<{ saved?: SavedMachineView[]; error?: string }>(MACHINE_PATH, {
                sessionId,
                only: "saved"
            });
            if (answer.saved) setList(answer.saved);
            setError(answer.error ?? "");
        } catch {
            setError(t("machine.errors.unreadable"));
        }
    }, [sessionId, t]);
    const { busy, run } = useMachineAction(refresh);
    useEffect(() => {
        void refresh();
        return ui.pollWhileVisible(() => void refresh(), LOOK_MS);
    }, [refresh]);

    const save = async () => {
        if (await run({ action: "save", sessionId, name: name.trim() }, t("machine.saved.saving"))) setName("");
    };

    const start = async (savedId: string) => {
        setStarting(savedId);
        try {
            const answer = await postLifecycle<{ id?: string; error?: string }>(MACHINE_PATH, {
                action: "start",
                sessionId,
                savedId
            });
            if (answer.id) window.location.assign(`/polar?session=${encodeURIComponent(answer.id)}`);
            else toast.show({ title: answer.error ?? t("machine.errors.failed") });
        } catch {
            toast.show({ title: t("machine.errors.failed") });
        } finally {
            setStarting("");
        }
    };

    return (
        <>
            <ui.DialogHeader>
                <ui.DialogTitle>{t("machine.saved.title")}</ui.DialogTitle>
                <ui.DialogDescription>{t("machine.saved.hint")}</ui.DialogDescription>
            </ui.DialogHeader>
            <form
                className="flex min-w-0 gap-2"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (name.trim() && !busy) void save();
                }}
            >
                <ui.Input
                    className="min-w-0 flex-1"
                    aria-label={t("machine.saved.name")}
                    placeholder={t("machine.saved.name")}
                    maxLength={60}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                />
                <ui.Button type="submit" className="shrink-0" disabled={!name.trim() || Boolean(busy)}>
                    {t("machine.saved.save")}
                </ui.Button>
            </form>
            {error ? <p className="text-xs text-danger">{error}</p> : null}
            {!list ? (
                error ? null : (
                    <ui.Skeleton className="h-16 w-full" />
                )
            ) : list.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("machine.saved.empty")}</p>
            ) : (
                <ul className="flex max-h-[45vh] min-w-0 flex-col divide-y divide-border overflow-y-auto overscroll-contain">
                    {list.map((entry) => (
                        <li key={entry.id} className="flex min-w-0 flex-wrap items-center gap-2 py-2">
                            <div className="min-w-0 flex-[1_1_10rem]">
                                <p className="truncate text-sm font-medium" title={entry.name}>
                                    {entry.name}
                                </p>
                                <p className="truncate text-xs text-muted-foreground">
                                    {entry.ready
                                        ? [
                                              entry.sizeBytes === null ? null : core.formatBytes(entry.sizeBytes),
                                              display.date(entry.createdAt)
                                          ]
                                              .filter(Boolean)
                                              .join(" - ")
                                        : t("machine.saved.savingNow")}
                                </p>
                            </div>
                            {entry.ready ? (
                                <div className="flex shrink-0 items-center gap-1">
                                    <ui.Button
                                        variant="outline"
                                        size="sm"
                                        className={TOUCH}
                                        disabled={Boolean(starting)}
                                        onClick={() => void start(entry.id)}
                                    >
                                        {starting === entry.id ? t("machine.saved.starting") : t("machine.saved.use")}
                                    </ui.Button>
                                    <ui.Button
                                        size="icon"
                                        variant="ghost"
                                        aria-label={t("machine.saved.restore")}
                                        title={
                                            entry.sameServer
                                                ? t("machine.saved.restore")
                                                : t("machine.errors.elsewhere")
                                        }
                                        disabled={!entry.sameServer || Boolean(busy)}
                                        onClick={() => setAsking({ kind: "restore", entry })}
                                    >
                                        <RotateCcw className="size-4" aria-hidden />
                                    </ui.Button>
                                    <ui.Button
                                        size="icon"
                                        variant="ghost"
                                        aria-label={t("machine.saved.delete")}
                                        title={t("machine.saved.delete")}
                                        disabled={Boolean(busy)}
                                        onClick={() => setAsking({ kind: "forget", entry })}
                                    >
                                        <Trash2 className="size-4" aria-hidden />
                                    </ui.Button>
                                </div>
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}
            <ui.ConfirmDeleteDialog
                open={asking !== null}
                onOpenChange={(next) => !next && setAsking(null)}
                name={asking?.entry.name ?? ""}
                requireTyping={false}
                kind={t("machine.saved.kind")}
                title={asking?.kind === "restore" ? t("machine.saved.restoreTitle") : undefined}
                question={asking?.kind === "restore" ? t("machine.saved.restoreQuestion") : undefined}
                confirmLabel={asking?.kind === "restore" ? t("machine.saved.restore") : undefined}
                pendingLabel={asking?.kind === "restore" ? t("machine.saved.restoring") : undefined}
                description={
                    asking?.kind === "restore" ? t("machine.saved.restoreHint") : t("machine.saved.deleteHint")
                }
                pending={busy === "restore" || busy === "forget"}
                onConfirm={() => {
                    if (!asking) return;
                    void run({ action: asking.kind, sessionId, savedId: asking.entry.id }).then(() =>
                        setAsking(null)
                    );
                }}
            />
        </>
    );
}

function Copies({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
    const t = useTranslations("polar");
    const [count, setCount] = useState("1");
    const { busy, run } = useMachineAction(async () => undefined);
    return (
        <>
            <ui.DialogHeader>
                <ui.DialogTitle>{t("machine.copies.title")}</ui.DialogTitle>
                <ui.DialogDescription>{t("machine.copies.hint")}</ui.DialogDescription>
            </ui.DialogHeader>
            <ui.Select
                aria-label={t("machine.copies.count")}
                value={count}
                onValueChange={setCount}
                options={["1", "2", "3", "4", "5"].map((value) => ({
                    value,
                    label: t("machine.copies.many", { count: Number(value) })
                }))}
            />
            <ui.DialogFooter>
                <ui.Button variant="outline" onClick={onDone}>
                    {t("machine.environment.cancel")}
                </ui.Button>
                <ui.Button
                    disabled={Boolean(busy)}
                    onClick={() =>
                        void run(
                            { action: "copy", sessionId, count: Number(count) },
                            t("machine.copies.started")
                        ).then((ok) => ok && onDone())
                    }
                >
                    {t("machine.copies.make")}
                </ui.Button>
            </ui.DialogFooter>
        </>
    );
}
