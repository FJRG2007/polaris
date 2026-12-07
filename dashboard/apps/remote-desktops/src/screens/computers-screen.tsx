"use client";

/**
 * My computers: `/remote-desktops`. A tile per computer the reader may use;
 * one click opens it over the whole window. The header paints at once, the
 * tiles from what this tab kept last time, refreshed behind them.
 *
 * An administrator of the app also sees every computer, adds, imports (from
 * Windows Remote Desktop files) and edits them,
 * shares each with people, teams and roles (Polaris's one share dialog), and
 * opens the connection log.
 */

import Link from "next/link";
import "../lib/share-subjects";
import { unwrap, useRemoteT } from "./i18n";
import { useCallback, useState } from "react";
import * as actions from "../actions/computers";
import { hostUi } from "@polaris/app-host/client";
import { ImportDialog } from "./import-dialog";
import { ComputerDialog } from "./computer-dialog";
import { COMPUTER_SUBJECT, type ComputerCard } from "../model/computers";
import { FileUp, History, Monitor, MoreHorizontal, Network, Plus, SquareTerminal } from "lucide-react";
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    EmptyState,
    PageHeader,
    Skeleton,
    useToast
} from "@polaris/ui";

const { ShareDialog } = hostUi.accessShareDialog;

interface Reading {
    computers: ComputerCard[];
    manager: boolean;
}

export function ComputersScreen({ manager: managerAtFirstPaint }: { manager: boolean }) {
    const t = useRemoteT();
    const toast = useToast();
    const [confirm, confirmDialog] = hostUi.confirmDialog.useConfirm();
    const load = useCallback(
        () => unwrap(() => actions.listComputersAction(), t("errors.loadFailed")).then(({ computers, manager }) => ({ computers, manager })),
        [t]
    );
    const reading = hostUi.liveRead.useLiveRead<Reading>({ cacheKey: "remote-desktops:computers", load });
    const manager = reading.data?.manager ?? managerAtFirstPaint;
    const computers = reading.data?.computers ?? null;
    const [editing, setEditing] = useState<{ id: string | null } | null>(null);
    const [sharing, setSharing] = useState<ComputerCard | null>(null);
    const [importing, setImporting] = useState(false);

    const saved = (computer: ComputerCard) => {
        const list = computers ?? [];
        const next = list.some((one) => one.id === computer.id)
            ? list.map((one) => (one.id === computer.id ? computer : one))
            : [...list, computer].sort((a, b) => a.name.localeCompare(b.name));
        reading.replace({ computers: next, manager });
    };

    const imported = (added: ComputerCard[]) => {
        const known = new Set(added.map((one) => one.id));
        const next = [...(computers ?? []).filter((one) => !known.has(one.id)), ...added].sort((a, b) => a.name.localeCompare(b.name));
        reading.replace({ computers: next, manager });
    };

    const remove = async (computer: ComputerCard) => {
        const ok = await confirm({
            title: t("remove.title", { name: computer.name }),
            description: t("remove.body"),
            confirmLabel: t("remove.confirm"),
            danger: true
        });
        if (!ok || !computers) return;
        const before = computers;
        // Optimistic: gone at once, back with the reason if the server says no.
        reading.replace({ computers: before.filter((one) => one.id !== computer.id), manager });
        try {
            await unwrap(() => actions.removeComputerAction({ id: computer.id }), t("errors.generic"));
        } catch (caught) {
            reading.replace({ computers: before, manager });
            toast.show({ title: caught instanceof Error ? caught.message : t("errors.generic") });
        }
    };

    return (
        <div className="flex w-full min-w-0 flex-col">
            <PageHeader
                title={t("title")}
                description={manager ? t("manageDescription") : t("description")}
                actions={
                    <div className="flex flex-wrap gap-2">
                        <Button asChild variant="outline" size="sm">
                            <Link href="/remote-desktops/networks">
                                <Network className="size-4 shrink-0" aria-hidden />
                                {t("actions.networks")}
                            </Link>
                        </Button>
                        {manager ? (
                            <>
                            <Button asChild variant="outline" size="sm">
                                <Link href="/remote-desktops/activity">
                                    <History className="size-4 shrink-0" aria-hidden />
                                    {t("actions.activity")}
                                </Link>
                            </Button>
                            <Button variant="outline" size="sm" onClick={() => setImporting(true)}>
                                <FileUp className="size-4 shrink-0" aria-hidden />
                                {t("actions.import")}
                            </Button>
                            <Button size="sm" onClick={() => setEditing({ id: null })}>
                                <Plus className="size-4 shrink-0" aria-hidden />
                                {t("actions.add")}
                            </Button>
                            </>
                        ) : null}
                    </div>
                }
            />
            {computers === null && reading.error ? (
                <EmptyState
                    icon={<Monitor className="size-5" aria-hidden />}
                    title={reading.error}
                    action={<Button onClick={reading.refresh}>{t("actions.retry")}</Button>}
                />
            ) : computers === null ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {Array.from({ length: 4 }, (_, index) => (
                        <Skeleton key={index} className="h-[5.5rem] rounded-lg" />
                    ))}
                </div>
            ) : computers.length === 0 ? (
                <EmptyState
                    icon={<Monitor className="size-5" aria-hidden />}
                    title={t("empty.title")}
                    description={manager ? t("empty.manageBody") : t("empty.body")}
                    action={
                        manager ? (
                            <div className="flex flex-wrap justify-center gap-2">
                                <Button variant="outline" onClick={() => setImporting(true)}>
                                    <FileUp className="size-4 shrink-0" aria-hidden />
                                    {t("actions.import")}
                                </Button>
                                <Button onClick={() => setEditing({ id: null })}>
                                    <Plus className="size-4 shrink-0" aria-hidden />
                                    {t("actions.add")}
                                </Button>
                            </div>
                        ) : undefined
                    }
                />
            ) : (
                <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {computers.map((computer) => (
                        <li key={computer.id} className="relative min-w-0">
                            <Link
                                href={`/remote-desktops/connect/${computer.id}`}
                                className="flex h-full min-w-0 items-start gap-3 rounded-lg border border-border bg-background p-3 pe-11 transition-colors hover:border-border-strong hover:bg-muted/40"
                            >
                                <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted">
                                    {computer.protocol === "ssh" ? (
                                        <SquareTerminal className="size-5 shrink-0" aria-hidden />
                                    ) : (
                                        <Monitor className="size-5 shrink-0" aria-hidden />
                                    )}
                                </span>
                                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                    <span className="truncate text-sm font-medium" title={computer.name}>
                                        {computer.name}
                                    </span>
                                    {computer.description ? (
                                        <span className="truncate text-xs text-muted-foreground" title={computer.description}>
                                            {computer.description}
                                        </span>
                                    ) : null}
                                    <span className="truncate text-xs text-muted-foreground">
                                        {t(`protocol.${computer.protocol}`)}
                                        {" · "}
                                        {computer.lastUsedAt ? (
                                            <>
                                                {t("card.lastUsed")}{" "}
                                                <hostUi.relativeTime.RelativeTime iso={computer.lastUsedAt} />
                                            </>
                                        ) : (
                                            t("card.neverUsed")
                                        )}
                                        {computer.storedSignIn ? null : ` · ${t("card.ownSignIn")}`}
                                        {computer.via ? ` · ${t("card.via", { name: computer.via.name })}` : null}
                                    </span>
                                    {computer.reach && computer.reach !== "reachable" ? (
                                        <span className="truncate text-xs text-warning">{t(`reach.short.${computer.reach}`)}</span>
                                    ) : null}
                                </span>
                            </Link>
                            {manager ? (
                                <div className="absolute end-2 top-2">
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <Button variant="ghost" size="sm" aria-label={computer.name}>
                                                <MoreHorizontal className="size-4 shrink-0" aria-hidden />
                                            </Button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="end">
                                            <DropdownMenuItem onSelect={() => setEditing({ id: computer.id })}>{t("actions.edit")}</DropdownMenuItem>
                                            <DropdownMenuItem onSelect={() => setSharing(computer)}>{t("actions.share")}</DropdownMenuItem>
                                            <DropdownMenuItem onSelect={() => void remove(computer)}>{t("actions.remove")}</DropdownMenuItem>
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                </div>
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}
            {editing ? (
                <ComputerDialog
                    computerId={editing.id}
                    onOpenChange={(open) => !open && setEditing(null)}
                    onSaved={(computer) => {
                        saved(computer);
                        setEditing(null);
                    }}
                />
            ) : null}
            {importing ? <ImportDialog onOpenChange={(open) => !open && setImporting(false)} onImported={imported} /> : null}
            {sharing ? (
                <ShareDialog
                    open
                    onOpenChange={(open: boolean) => !open && setSharing(null)}
                    subject={COMPUTER_SUBJECT}
                    subjectId={sharing.id}
                    name={sharing.name}
                />
            ) : null}
            {confirmDialog}
        </div>
    );
}
