"use client";

/**
 * Virtual machines: the hypervisors Polaris is connected to and the machines
 * on each. The frame paints at once; the connection list and the machines are
 * read in the browser, the last copy kept from the previous visit drawn first.
 */

import { hostUi } from "@polaris/app-host/client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { MonitorCog, MoreHorizontal, Plus, RefreshCw, Server } from "lucide-react";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    EmptyState,
    Select,
    Skeleton
} from "@polaris/ui";
import { useVmT } from "./i18n";
import * as actions from "../actions/machines";
import { CreateDialog } from "./create-dialog";
import { MachinePanel } from "./machine-panel";
import { ConnectDialog } from "./connect-dialog";
import type { ConnectionView } from "../lib/service";
import type { InstanceSummary } from "../lib/engine/types";

const OVERVIEW_KEY = "polaris.virtual-machines.overview";
const instancesKey = (id: string) => `polaris.virtual-machines.instances.${id}`;
const POLL_MS = 10_000;

function readKept<T>(key: string): T | null {
    try {
        const raw = window.localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as T) : null;
    } catch {
        return null;
    }
}

function keep(key: string, value: unknown): void {
    try {
        window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // Storage full or off: the next visit reads from the server.
    }
}

type Overview = { connections: ConnectionView[]; manage: boolean };

export function MachinesScreen({ initialConnection }: { initialConnection?: string }) {
    const t = useVmT();
    const [confirm, confirmDialog] = hostUi.confirmDialog.useConfirm();
    const [overview, setOverview] = useState<Overview | null>(null);
    const [connectionId, setConnectionId] = useState<string>(initialConnection ?? "");
    const [instances, setInstances] = useState<InstanceSummary[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState<Record<string, string>>({});
    const [connecting, setConnecting] = useState(false);
    const [creating, setCreating] = useState(false);
    const [open, setOpen] = useState<InstanceSummary | null>(null);

    const loadOverview = useCallback(async () => {
        const answer = await actions.overviewAction();
        if (!answer.ok) return setError(answer.error);
        const next = { connections: answer.connections, manage: answer.manage };
        setOverview(next);
        keep(OVERVIEW_KEY, next);
        setConnectionId((current) => (next.connections.some((one) => one.id === current) ? current : (next.connections[0]?.id ?? "")));
    }, []);

    const loadInstances = useCallback(async (id: string) => {
        if (!id) return;
        const answer = await actions.instancesAction(id);
        if (!answer.ok) return setError(answer.error);
        setError(null);
        setInstances(answer.instances);
        keep(instancesKey(id), answer.instances);
    }, []);

    useEffect(() => {
        const kept = readKept<Overview>(OVERVIEW_KEY);
        if (kept) {
            setOverview(kept);
            setConnectionId((current) => current || (kept.connections[0]?.id ?? ""));
        }
        void loadOverview();
    }, [loadOverview]);

    useEffect(() => {
        if (!connectionId) return;
        setInstances(readKept<InstanceSummary[]>(instancesKey(connectionId)));
        void loadInstances(connectionId);
        const timer = window.setInterval(() => document.visibilityState === "visible" && void loadInstances(connectionId), POLL_MS);
        return () => window.clearInterval(timer);
    }, [connectionId, loadInstances]);

    const connection = overview?.connections.find((one) => one.id === connectionId) ?? null;
    const manage = overview?.manage ?? false;

    const power = async (instance: InstanceSummary, action: "start" | "stop" | "restart") => {
        setBusy((all) => ({ ...all, [instance.name]: t(`power.busy.${action}`) }));
        const answer = await actions.powerAction({ connectionId, name: instance.name, action });
        setBusy(({ [instance.name]: _dropped, ...rest }) => rest);
        if (!answer.ok) setError(answer.error);
        await loadInstances(connectionId);
    };

    const remove = async (instance: InstanceSummary) => {
        const yes = await confirm({
            title: t("delete.title", { name: instance.name }),
            description: t("delete.description"),
            confirmLabel: t("delete.confirm"),
            danger: true
        });
        if (!yes) return;
        // Optimistic: gone from the list now, back if the hypervisor refuses.
        const before = instances;
        setInstances((list) => list?.filter((one) => one.name !== instance.name) ?? null);
        const answer = await actions.deleteAction({ connectionId, name: instance.name });
        if (!answer.ok) {
            setInstances(before);
            setError(answer.error);
        }
    };

    /** The connection holds a credential, so it stays until the server drops it. */
    const [forgetting, setForgetting] = useState(false);
    const forget = async () => {
        if (!connection) return;
        await confirm({
            title: t("connections.forgetTitle", { name: connection.name }),
            description: t("connections.forgetDescription"),
            confirmLabel: t("connections.forget"),
            pendingLabel: t("connections.forgetting"),
            danger: true,
            run: () => forgetNow(connection.id)
        });
    };

    const forgetNow = async (id: string) => {
        setForgetting(true);
        const answer = await actions.removeConnectionAction(id);
        if (answer.ok) await loadOverview();
        else setError(answer.error);
        setForgetting(false);
    };

    const options = useMemo(() => overview?.connections.map((one) => ({ value: one.id, label: one.name })) ?? [], [overview]);

    return (
        <div className="flex min-h-0 flex-col gap-4 p-4 md:p-6">
            <header className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1 basis-48">
                    <h1 className="truncate text-lg font-semibold">{t("title")}</h1>
                    <p className="truncate text-sm text-muted-foreground">{t("subtitle")}</p>
                </div>
                {options.length > 1 && (
                    <div className="w-56 max-w-full">
                        <Select value={connectionId} onValueChange={setConnectionId} options={options} aria-label={t("connections.pick")} />
                    </div>
                )}
                {connection && (
                    <Button variant="outline" size="sm" onClick={() => void loadInstances(connectionId)} aria-label={t("refresh")}>
                        <RefreshCw className="size-4 shrink-0" />
                    </Button>
                )}
                {manage && connection && (
                    <Button size="sm" onClick={() => setCreating(true)}>
                        <Plus className="size-4 shrink-0" />
                        {t("create.open")}
                    </Button>
                )}
                {manage && (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                size="sm"
                                disabled={forgetting}
                                aria-label={t("connections.menu")}
                            >
                                <MoreHorizontal className="size-4 shrink-0" />
                                {forgetting && t("connections.forgetting")}
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => setConnecting(true)}>{t("connections.add")}</DropdownMenuItem>
                            {connection && <DropdownMenuItem onSelect={() => void forget()}>{t("connections.forget")}</DropdownMenuItem>}
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}
            </header>

            {error && (
                <p role="alert" className="rounded-md border border-danger-edge bg-danger-soft px-3 py-2 text-sm text-danger-ink">
                    {error}
                </p>
            )}

            {overview === null ? (
                <Skeleton className="h-40 w-full" />
            ) : overview.connections.length === 0 ? (
                <EmptyState
                    icon={<Server className="size-5" />}
                    title={t("connections.empty")}
                    description={manage ? t("connections.emptyHint") : t("connections.emptyAskAdmin")}
                    action={manage ? <Button onClick={() => setConnecting(true)}>{t("connections.add")}</Button> : undefined}
                />
            ) : instances === null ? (
                <Skeleton className="h-40 w-full" />
            ) : instances.length === 0 ? (
                <EmptyState
                    icon={<MonitorCog className="size-5" />}
                    title={t("machines.empty")}
                    description={manage ? t("machines.emptyHint") : t("machines.emptyReadOnly")}
                    action={manage ? <Button onClick={() => setCreating(true)}>{t("create.open")}</Button> : undefined}
                />
            ) : (
                <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full min-w-[640px] text-sm">
                        <thead className="text-left text-xs text-muted-foreground">
                            <tr>
                                <th className="px-3 py-2 font-medium">{t("machines.name")}</th>
                                <th className="px-3 py-2 font-medium">{t("machines.kind")}</th>
                                <th className="px-3 py-2 font-medium">{t("machines.status")}</th>
                                <th className="px-3 py-2 font-medium">{t("machines.size")}</th>
                                <th className="w-12 px-3 py-2" />
                            </tr>
                        </thead>
                        <tbody>
                            {instances.map((instance) => (
                                <tr key={instance.name} className="border-t border-border">
                                    <td className="max-w-[260px] px-3 py-2">
                                        <button type="button" className="block max-w-full truncate font-medium hover:underline" title={instance.name} onClick={() => setOpen(instance)}>
                                            {instance.name}
                                        </button>
                                        {instance.image && (
                                            <span className="block truncate text-xs text-muted-foreground" title={instance.image}>
                                                {instance.image}
                                            </span>
                                        )}
                                    </td>
                                    <td className="px-3 py-2">{t(instance.kind === "virtual-machine" ? "machines.vm" : "machines.container")}</td>
                                    <td className="px-3 py-2">
                                        <Badge variant={busy[instance.name] ? "warning" : instance.running ? "success" : "neutral"}>
                                            {busy[instance.name] ?? statusLabel(t, instance.status)}
                                        </Badge>
                                    </td>
                                    <td className="px-3 py-2 text-muted-foreground">
                                        {t("machines.sizeValue", { cpus: instance.cpus ?? "-", memory: instance.memoryMiB ? Math.round(instance.memoryMiB / 102.4) / 10 : "-" })}
                                    </td>
                                    <td className="px-3 py-2 text-right">
                                        <DropdownMenu>
                                            <DropdownMenuTrigger asChild>
                                                <Button variant="ghost" size="sm" aria-label={t("machines.actions", { name: instance.name })} disabled={Boolean(busy[instance.name])}>
                                                    <MoreHorizontal className="size-4 shrink-0" />
                                                </Button>
                                            </DropdownMenuTrigger>
                                            <DropdownMenuContent align="end">
                                                <DropdownMenuItem onSelect={() => setOpen(instance)}>{t("machines.open")}</DropdownMenuItem>
                                                {!instance.running && <DropdownMenuItem onSelect={() => void power(instance, "start")}>{t("power.start")}</DropdownMenuItem>}
                                                {instance.running && <DropdownMenuItem onSelect={() => void power(instance, "stop")}>{t("power.stop")}</DropdownMenuItem>}
                                                {instance.running && <DropdownMenuItem onSelect={() => void power(instance, "restart")}>{t("power.restart")}</DropdownMenuItem>}
                                                {manage && <DropdownMenuItem onSelect={() => void remove(instance)}>{t("delete.open")}</DropdownMenuItem>}
                                            </DropdownMenuContent>
                                        </DropdownMenu>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {connecting && (
                <ConnectDialog
                    onClose={() => setConnecting(false)}
                    onConnected={async (made) => {
                        setConnecting(false);
                        await loadOverview();
                        setConnectionId(made.id);
                    }}
                />
            )}
            {creating && connection && (
                <CreateDialog
                    connection={connection}
                    onClose={() => setCreating(false)}
                    onCreated={async () => {
                        setCreating(false);
                        await loadInstances(connectionId);
                    }}
                />
            )}
            {open && connection && (
                <Dialog open onOpenChange={(next) => !next && setOpen(null)}>
                    <DialogContent className="max-h-[90vh] w-[min(56rem,calc(100vw-2rem))] max-w-none overflow-y-auto">
                        <DialogHeader>
                            <DialogTitle className="truncate">{open.name}</DialogTitle>
                            <DialogDescription>{t(open.kind === "virtual-machine" ? "machines.vm" : "machines.container")}</DialogDescription>
                        </DialogHeader>
                        <MachinePanel connection={connection} instance={open} manage={manage} onChanged={() => void loadInstances(connectionId)} />
                        <DialogFooter>
                            <Button variant="outline" onClick={() => setOpen(null)}>
                                {t("close")}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            )}
            {confirmDialog}
        </div>
    );
}

/** Incus's state word, in the reader's language where it is one Polaris knows. */
export function statusLabel(t: ReturnType<typeof useVmT>, status: string): string {
    const known = ["Running", "Stopped", "Frozen", "Error", "Starting", "Stopping"];
    return known.includes(status) ? t(`status.${status.toLowerCase()}`) : status;
}
