"use client";

/**
 * `/remote-desktops/networks`: the ways this Polaris reaches computers it
 * cannot dial directly, for everyone who uses the app. Each person sees their
 * own networks, their organizations' and everyone's; Edit and Remove are
 * offered only on the ones they may change (`manageable`, decided by the same
 * rule the server enforces), and Add only in the places they may add to.
 */

import Link from "next/link";
import { PathDialog } from "./path-dialog";
import { ConnectorStatus } from "./connector-status";
import { unwrap, useRemoteT } from "./i18n";
import { useCallback, useState } from "react";
import * as actions from "../actions/computers";
import { hostUi } from "@polaris/app-host/client";
import type { PathOrg, PathScope, PathView, TailnetSupport } from "../model/networks";
import { ArrowLeft, MoreHorizontal, Network, Plus } from "lucide-react";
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

interface Reading {
    paths: PathView[];
    orgs: PathOrg[];
    scopes: PathScope[];
    tailnet: TailnetSupport;
}

export function NetworksScreen() {
    const t = useRemoteT();
    const toast = useToast();
    const [confirm, confirmDialog] = hostUi.confirmDialog.useConfirm();
    const load = useCallback(() => unwrap(() => actions.listPathsAction(), t("errors.loadFailed")), [t]);
    const reading = hostUi.liveRead.useLiveRead<Reading>({ cacheKey: "remote-desktops:networks", load });
    const data = reading.data;
    const [editing, setEditing] = useState<{ path: PathView | null } | null>(null);

    const saved = (path: PathView) => {
        if (!data) return;
        const rest = data.paths.filter((one) => one.id !== path.id);
        reading.replace({ ...data, paths: [...rest, path].sort((a, b) => a.name.localeCompare(b.name)) });
        setEditing(null);
    };

    const remove = async (path: PathView) => {
        const ok = await confirm({
            title: t("networks.removeTitle", { name: path.name }),
            description: t("networks.removeBody"),
            confirmLabel: t("remove.confirm"),
            danger: true
        });
        if (!ok || !data) return;
        // Optimistic: gone at once, back with the reason if the server says no.
        reading.replace({ ...data, paths: data.paths.filter((one) => one.id !== path.id) });
        try {
            await unwrap(() => actions.removePathAction({ id: path.id }), t("errors.generic"));
        } catch (caught) {
            reading.replace(data);
            toast.show({ title: caught instanceof Error ? caught.message : t("errors.generic") });
        }
    };

    /** Where a path goes, as its row says it: the jump host, or the tailnet's control server. */
    const where = (path: PathView) =>
        path.kind === "tailscale" ? (path.loginServer ?? t("networks.tailscaleServer")) : `${path.username}@${path.host}:${path.port}`;

    const owner = (path: PathView) =>
        path.scope === "organization" ? (path.orgName ?? t("networks.scope.organization")) : t(`networks.scope.${path.scope}`);

    return (
        <div className="flex w-full min-w-0 flex-col">
            <Link
                data-swipe-back
                href="/remote-desktops"
                className="mb-3 inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
                <ArrowLeft className="size-4 shrink-0" aria-hidden />
                {t("actions.back")}
            </Link>
            <PageHeader
                title={t("networks.title")}
                description={t("networks.description")}
                actions={
                    <Button size="sm" disabled={!data} onClick={() => setEditing({ path: null })}>
                        <Plus className="size-4 shrink-0" aria-hidden />
                        {t("networks.add")}
                    </Button>
                }
            />
            {!data && reading.error ? (
                <EmptyState title={reading.error} action={<Button onClick={reading.refresh}>{t("actions.retry")}</Button>} />
            ) : !data ? (
                <div className="flex flex-col gap-2">
                    {Array.from({ length: 3 }, (_, index) => (
                        <Skeleton key={index} className="h-14" />
                    ))}
                </div>
            ) : data.paths.length === 0 ? (
                <EmptyState icon={<Network className="size-5" aria-hidden />} title={t("networks.empty")} description={t("networks.emptyBody")} />
            ) : (
                <ul className="flex flex-col gap-2">
                    {data.paths.map((path) => (
                        <li key={path.id} className="flex min-w-0 items-center gap-3 rounded-lg border border-border bg-background p-3">
                            <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted">
                                <Network className="size-5 shrink-0" aria-hidden />
                            </span>
                            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <span className="truncate text-sm font-medium" title={path.name}>
                                    {path.name}
                                </span>
                                <span className="truncate text-xs text-muted-foreground" title={where(path)}>
                                    {t(`networks.kind.${path.kind}`)} · {where(path)} · {owner(path)}
                                </span>
                                {path.kind === "tailscale" ? <ConnectorStatus pathId={path.id} manageable={path.manageable} /> : null}
                            </span>
                            {path.manageable ? (
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button variant="ghost" size="sm" aria-label={path.name}>
                                            <MoreHorizontal className="size-4 shrink-0" aria-hidden />
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end">
                                        <DropdownMenuItem onSelect={() => setEditing({ path })}>{t("actions.edit")}</DropdownMenuItem>
                                        <DropdownMenuItem variant="danger" onSelect={() => void remove(path)}>{t("actions.remove")}</DropdownMenuItem>
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            ) : (
                                <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{t("networks.readOnly")}</span>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {editing && data ? (
                <PathDialog
                    path={editing.path}
                    scopes={data.scopes}
                    orgs={data.orgs}
                    tailnet={data.tailnet}
                    onOpenChange={(open) => !open && setEditing(null)}
                    onSaved={saved}
                />
            ) : null}
            {confirmDialog}
        </div>
    );
}
