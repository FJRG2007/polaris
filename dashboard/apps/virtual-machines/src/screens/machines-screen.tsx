"use client";

/**
 * Virtual machines: the hypervisors Polaris is connected to and the machines
 * on each. The frame paints at once; the connection list and the machines are
 * read in the browser, the last copy kept from the previous visit drawn first.
 */

import { hostUi } from "@polaris/app-host/client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRightLeft, Copy, History, MonitorCog, MoreHorizontal, Pause, Play, Plus, RefreshCw, RotateCw, Server, Square, SquareArrowOutUpRight, Trash2, type LucideIcon } from "lucide-react";
import {
    Badge,
    Button,
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuTrigger,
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
    Input,
    Select,
    Skeleton
} from "@polaris/ui";
import { useVmT } from "./i18n";
import * as actions from "../actions/machines";
import { CopyDialog } from "./copy-dialog";
import { MoveDialog } from "./move-dialog";
import { ActivityList } from "./activity-list";
import { CreateDialog } from "./create-dialog";
import { bytesLabel, MachinePanel } from "./machine-panel";
import { ConnectDialog } from "./connect-dialog";
import type { ConnectionView, MachineView } from "../lib/service";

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

type Overview = { connections: ConnectionView[]; manage: boolean; backups: boolean; ports: boolean };
type Power = "start" | "stop" | "restart" | "pause" | "resume";
type Row = { connection: ConnectionView; machine: MachineView };

/** Every hypervisor at once. */
const ALL = "all";
/** Rows drawn before asking for more. */
const PAGE = 100;

const idOf = (row: Row) => `${row.connection.id}/${row.machine.name}`;

const STATES = ["all", "running", "paused", "stopped"] as const;
type StateFilter = (typeof STATES)[number];

function inState(machine: MachineView, state: StateFilter): boolean {
    if (state === "all") return true;
    if (state === "running") return machine.running;
    if (state === "paused") return machine.status === "Frozen";
    return machine.status === "Stopped";
}

interface MenuAction {
    readonly key: string;
    readonly label: string;
    readonly icon: LucideIcon;
    readonly run: () => void;
}

export function MachinesScreen({ initialConnection }: { initialConnection?: string }) {
    const t = useVmT();
    const [confirm, confirmDialog] = hostUi.confirmDialog.useConfirm();
    const [overview, setOverview] = useState<Overview | null>(null);
    const [shown, setShown] = useState<string>(initialConnection ?? ALL);
    const [machines, setMachines] = useState<Record<string, MachineView[]>>({});
    const [failures, setFailures] = useState<Record<string, string>>({});
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState<Record<string, string>>({});
    const [connecting, setConnecting] = useState(false);
    const [creatingOn, setCreatingOn] = useState<ConnectionView | null>(null);
    const [copying, setCopying] = useState<Row | null>(null);
    const [moving, setMoving] = useState<Row | null>(null);
    const [activity, setActivity] = useState(false);
    const [activityError, setActivityError] = useState<string | null>(null);
    const [open, setOpen] = useState<{ connectionId: string; name: string } | null>(null);
    const [search, setSearch] = useState("");
    const [state, setState] = useState<StateFilter>("all");
    const [limit, setLimit] = useState(PAGE);

    const loadOverview = useCallback(async () => {
        const answer = await actions.overviewAction();
        if (!answer.ok) return setError(answer.error);
        const next = { connections: answer.connections, manage: answer.manage, backups: answer.backups, ports: answer.ports };
        setOverview(next);
        keep(OVERVIEW_KEY, next);
        setShown((current) => (next.connections.some((one) => one.id === current) ? current : ALL));
    }, []);

    const loadMachines = useCallback(async (id: string) => {
        const answer = await actions.instancesAction(id);
        setFailures(({ [id]: _dropped, ...rest }) => (answer.ok ? rest : { ...rest, [id]: answer.error }));
        if (!answer.ok) return;
        setMachines((all) => ({ ...all, [id]: answer.instances }));
        keep(instancesKey(id), answer.instances);
    }, []);

    useEffect(() => {
        const kept = readKept<Overview>(OVERVIEW_KEY);
        if (kept) setOverview(kept);
        void loadOverview();
    }, [loadOverview]);

    const connections = useMemo(() => overview?.connections ?? [], [overview]);
    const watched = useMemo(() => connections.filter((one) => shown === ALL || one.id === shown), [connections, shown]);
    const watchedKey = watched.map((one) => one.id).join(",");

    useEffect(() => {
        const ids = watchedKey ? watchedKey.split(",") : [];
        if (ids.length === 0) return;
        setMachines((all) => {
            const next = { ...all };
            for (const id of ids) {
                const kept = next[id] ? null : readKept<MachineView[]>(instancesKey(id));
                if (kept) next[id] = kept;
            }
            return next;
        });
        const read = () => ids.forEach((id) => void loadMachines(id));
        read();
        const timer = window.setInterval(() => document.visibilityState === "visible" && read(), POLL_MS);
        return () => window.clearInterval(timer);
    }, [watchedKey, loadMachines]);

    const manage = overview?.manage ?? false;
    const chosen = connections.find((one) => one.id === shown) ?? null;
    const creatable = chosen ?? connections[0] ?? null;

    const rows = useMemo<Row[]>(() => watched.flatMap((connection) => (machines[connection.id] ?? []).map((machine) => ({ connection, machine }))), [watched, machines]);
    const found = useMemo(() => {
        const words = search.trim().toLowerCase();
        return rows.filter(
            ({ connection, machine }) => inState(machine, state) && (!words || [machine.name, machine.image ?? "", connection.name].some((text) => text.toLowerCase().includes(words)))
        );
    }, [rows, search, state]);
    const waiting = watched.some((one) => machines[one.id] === undefined && failures[one.id] === undefined);
    const opened = open ? (rows.find((row) => row.connection.id === open.connectionId && row.machine.name === open.name) ?? null) : null;

    const power = async (row: Row, action: Power) => {
        const id = idOf(row);
        setBusy((all) => ({ ...all, [id]: t(`power.busy.${action}`) }));
        const answer = await actions.powerAction({ connectionId: row.connection.id, name: row.machine.name, action });
        setError(answer.ok ? null : answer.error);
        await loadMachines(row.connection.id);
        setBusy(({ [id]: _dropped, ...rest }) => rest);
    };

    const remove = async (row: Row) => {
        const { connection, machine } = row;
        const yes = await confirm({
            title: t("delete.title", { name: machine.name }),
            description: t(machine.status === "Stopped" ? "delete.description" : "delete.runningDescription"),
            confirmLabel: t("delete.confirm"),
            danger: true
        });
        if (!yes) return;
        // Optimistic: gone from the list now, back if the hypervisor refuses.
        const before = machines[connection.id];
        setMachines((all) => ({ ...all, [connection.id]: (all[connection.id] ?? []).filter((one) => one.name !== machine.name) }));
        const answer = await actions.deleteAction({ connectionId: connection.id, name: machine.name });
        if (!answer.ok) {
            if (before) setMachines((all) => ({ ...all, [connection.id]: before }));
            setError(answer.error);
        } else setError(null);
    };

    /** The connection holds a credential, so it stays until the server drops it. */
    const [forgetting, setForgetting] = useState(false);
    const forget = async () => {
        if (!chosen) return;
        await confirm({
            title: t("connections.forgetTitle", { name: chosen.name }),
            description: t("connections.forgetDescription"),
            confirmLabel: t("connections.forget"),
            pendingLabel: t("connections.forgetting"),
            danger: true,
            run: () => forgetNow(chosen.id)
        });
    };

    const forgetNow = async (id: string) => {
        setForgetting(true);
        const answer = await actions.removeConnectionAction(id);
        if (answer.ok) await loadOverview();
        else setError(answer.error);
        setForgetting(false);
    };

    const menuOf = (row: Row): MenuAction[] => {
        const { machine } = row;
        const opens: MenuAction = { key: "open", label: t("machines.open"), icon: SquareArrowOutUpRight, run: () => setOpen({ connectionId: row.connection.id, name: machine.name }) };
        // Nothing else can be done to it until it has arrived.
        if (machine.moving) return [opens];
        const act = (key: Power, icon: LucideIcon): MenuAction => ({ key, icon, label: t(`power.${key}`), run: () => void power(row, key) });
        const frozen = machine.status === "Frozen";
        return [
            opens,
            ...(frozen ? [act("resume", Play)] : []),
            ...(!machine.running && !frozen ? [act("start", Play)] : []),
            ...(machine.running ? [act("pause", Pause)] : []),
            ...(machine.running || frozen ? [act("stop", Square), act("restart", RotateCw)] : []),
            ...(manage
                ? [
                      { key: "copy", label: t("copy.open"), icon: Copy, run: () => setCopying(row) },
                      ...(connections.length > 1 ? [{ key: "move", label: t("move.open"), icon: ArrowRightLeft, run: () => setMoving(row) }] : []),
                      { key: "delete", label: t("delete.open"), icon: Trash2, run: () => void remove(row) }
                  ]
                : [])
        ];
    };

    const failed = watched.filter((one) => failures[one.id] !== undefined);

    return (
        <div className="flex min-h-0 flex-col gap-4 p-4 md:p-6">
            <header className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1 basis-48">
                    <h1 className="truncate text-lg font-semibold">{t("title")}</h1>
                    <p className="truncate text-sm text-muted-foreground">{t("subtitle")}</p>
                </div>
                {connections.length > 1 && (
                    <div className="w-56 max-w-full">
                        <Select
                            value={shown}
                            onValueChange={(value) => {
                                setShown(value);
                                setLimit(PAGE);
                            }}
                            options={[{ value: ALL, label: t("connections.all") }, ...connections.map((one) => ({ value: one.id, label: one.name }))]}
                            aria-label={t("connections.pick")}
                        />
                    </div>
                )}
                {connections.length > 0 && (
                    <>
                        <Button variant="outline" size="sm" onClick={() => watched.forEach((one) => void loadMachines(one.id))} aria-label={t("refresh")}>
                            <RefreshCw className="size-4 shrink-0" />
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => setActivity(true)}>
                            <History className="size-4 shrink-0" />
                            {t("activity.title")}
                        </Button>
                    </>
                )}
                {manage && creatable && (
                    <Button size="sm" onClick={() => setCreatingOn(creatable)}>
                        <Plus className="size-4 shrink-0" />
                        {t("create.open")}
                    </Button>
                )}
                {manage && (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="sm" disabled={forgetting} aria-label={t("connections.menu")}>
                                <MoreHorizontal className="size-4 shrink-0" />
                                {forgetting && t("connections.forgetting")}
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => setConnecting(true)}>{t("connections.add")}</DropdownMenuItem>
                            {chosen ? (
                                <DropdownMenuItem onSelect={() => void forget()}>{t("connections.forget")}</DropdownMenuItem>
                            ) : (
                                connections.map((one) => (
                                    <DropdownMenuItem key={one.id} onSelect={() => setShown(one.id)}>
                                        {t("connections.show", { name: one.name })}
                                    </DropdownMenuItem>
                                ))
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}
            </header>

            {error && (
                <p role="alert" className="rounded-md border border-danger-edge bg-danger-soft px-3 py-2 text-sm text-danger-ink">
                    {error}
                </p>
            )}
            {failed.map((one) => (
                <p key={one.id} role="alert" className="rounded-md border border-danger-edge bg-danger-soft px-3 py-2 text-sm text-danger-ink">
                    {one.name}: {failures[one.id]}
                </p>
            ))}

            {overview === null ? (
                <Skeleton className="h-40 w-full" />
            ) : connections.length === 0 ? (
                <EmptyState
                    icon={<Server className="size-5" />}
                    title={t("connections.empty")}
                    description={manage ? t("connections.emptyHint") : t("connections.emptyAskAdmin")}
                    action={manage ? <Button onClick={() => setConnecting(true)}>{t("connections.add")}</Button> : undefined}
                />
            ) : rows.length === 0 && waiting ? (
                <Skeleton className="h-40 w-full" />
            ) : rows.length === 0 && failed.length > 0 ? null : rows.length === 0 ? (
                <EmptyState
                    icon={<MonitorCog className="size-5" />}
                    title={t("machines.empty")}
                    description={manage ? t("machines.emptyHint") : t("machines.emptyReadOnly")}
                    action={manage && creatable ? <Button onClick={() => setCreatingOn(creatable)}>{t("create.open")}</Button> : undefined}
                />
            ) : (
                <>
                    <div className="flex flex-wrap items-center gap-2">
                        <Input
                            className="min-w-0 flex-1 basis-48 sm:max-w-xs"
                            value={search}
                            onChange={(event) => {
                                setSearch(event.target.value);
                                setLimit(PAGE);
                            }}
                            placeholder={t("machines.search")}
                            aria-label={t("machines.search")}
                        />
                        <div className="w-44 max-w-full">
                            <Select
                                value={state}
                                onValueChange={(value) => {
                                    setState(value as StateFilter);
                                    setLimit(PAGE);
                                }}
                                aria-label={t("machines.status")}
                                options={STATES.map((one) => ({ value: one, label: t(`machines.states.${one}`, { count: rows.filter((row) => inState(row.machine, one)).length }) }))}
                            />
                        </div>
                    </div>
                    {found.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t("machines.noMatch")}</p>
                    ) : (
                        <div className="overflow-x-auto rounded-lg border border-border">
                            <table className="w-full min-w-[760px] text-sm">
                                <thead className="text-left text-xs text-muted-foreground">
                                    <tr>
                                        <th className="px-3 py-2 font-medium">{t("machines.name")}</th>
                                        <th className="px-3 py-2 font-medium">{t("machines.status")}</th>
                                        <th className="px-3 py-2 font-medium">{t("machines.kind")}</th>
                                        <th className="px-3 py-2 font-medium">{t("machines.size")}</th>
                                        {watched.length > 1 && <th className="px-3 py-2 font-medium">{t("connections.pick")}</th>}
                                        <th className="px-3 py-2 font-medium">{t("machines.created")}</th>
                                        <th className="w-12 px-3 py-2" />
                                    </tr>
                                </thead>
                                <tbody>
                                    {found.slice(0, limit).map((row) => (
                                        <MachineRow key={idOf(row)} row={row} busy={busy[idOf(row)]} showConnection={watched.length > 1} menu={menuOf(row)} />
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    {found.length > limit && (
                        <Button variant="outline" size="sm" className="self-center" onClick={() => setLimit((count) => count + PAGE)}>
                            {t("activity.more")}
                        </Button>
                    )}
                </>
            )}

            {connecting && (
                <ConnectDialog
                    onClose={() => setConnecting(false)}
                    onConnected={async (made) => {
                        setConnecting(false);
                        await loadOverview();
                        setShown(made.id);
                    }}
                />
            )}
            {creatingOn && (
                <CreateDialog
                    connection={creatingOn}
                    connections={connections}
                    onPick={setCreatingOn}
                    onClose={() => setCreatingOn(null)}
                    onCreated={async () => {
                        const { id } = creatingOn;
                        setCreatingOn(null);
                        await loadMachines(id);
                    }}
                />
            )}
            {copying && (
                <CopyDialog
                    target={{ connectionId: copying.connection.id, name: copying.machine.name }}
                    snapshot={null}
                    onClose={() => setCopying(null)}
                    onCopied={async () => {
                        const { id } = copying.connection;
                        setCopying(null);
                        await loadMachines(id);
                    }}
                />
            )}
            {moving && (
                <MoveDialog
                    target={{ connectionId: moving.connection.id, name: moving.machine.name }}
                    connections={connections}
                    onClose={() => setMoving(null)}
                    onStarted={async () => {
                        const { id } = moving.connection;
                        setMoving(null);
                        await loadMachines(id);
                    }}
                />
            )}
            {activity && (
                <Dialog open onOpenChange={(next) => !next && setActivity(false)}>
                    <DialogContent className="max-h-[90vh] w-[min(44rem,calc(100vw-2rem))] max-w-none overflow-y-auto">
                        <DialogHeader>
                            <DialogTitle>{t("activity.title")}</DialogTitle>
                            <DialogDescription>{t("activity.description")}</DialogDescription>
                        </DialogHeader>
                        {activityError && (
                            <p role="alert" className="text-sm text-danger-ink">
                                {activityError}
                            </p>
                        )}
                        <ActivityList {...(chosen ? { connectionId: chosen.id } : {})} onError={setActivityError} />
                    </DialogContent>
                </Dialog>
            )}
            {opened && (
                <Dialog open onOpenChange={(next) => !next && setOpen(null)}>
                    <DialogContent className="max-h-[90vh] w-[min(60rem,calc(100vw-2rem))] max-w-none overflow-y-auto">
                        <DialogHeader>
                            <DialogTitle className="flex min-w-0 items-center gap-2">
                                <span className="truncate" title={opened.machine.name}>
                                    {opened.machine.name}
                                </span>
                                <StateBadge machine={opened.machine} busy={busy[idOf(opened)]} />
                            </DialogTitle>
                            <DialogDescription>
                                {t(opened.machine.kind === "virtual-machine" ? "machines.vm" : "machines.container")}
                                {(opened.machine.moving || opened.machine.pausesAt || opened.machine.pausedIdle) && <span aria-hidden> - </span>}
                                <PausesIn machine={opened.machine} />
                            </DialogDescription>
                        </DialogHeader>
                        <div className="flex min-w-0 flex-col gap-4">
                            <div className="flex flex-wrap gap-2">
                                {menuOf(opened)
                                    .filter((one) => one.key !== "open" && one.key !== "delete")
                                    .map((one) => (
                                        <Button key={one.key} size="sm" variant="outline" disabled={Boolean(busy[idOf(opened)])} onClick={one.run}>
                                            <one.icon className="size-4 shrink-0" />
                                            {one.label}
                                        </Button>
                                    ))}
                            </div>
                            <MachinePanel connection={opened.connection} instance={opened.machine} manage={manage} backups={overview?.backups ?? false} ports={overview?.ports ?? false} onChanged={() => void loadMachines(opened.connection.id)} />
                        </div>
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

function StateBadge({ machine, busy }: { machine: MachineView; busy: string | undefined }) {
    const t = useVmT();
    return <Badge variant={busy || machine.status === "Frozen" ? "warning" : machine.running ? "success" : "neutral"}>{busy ?? statusLabel(t, machine.status)}</Badge>;
}

function movingLabel(t: ReturnType<typeof useVmT>, { to, stage, bytes }: NonNullable<MachineView["moving"]>): string {
    if (stage === "cleaning") return t("move.finishing", { to });
    return bytes > 0 ? t("move.progressSize", { to, size: bytesLabel(bytes) }) : t("move.progress", { to });
}

/** Where it is going, when it pauses if nobody uses it, or that it did. */
function PausesIn({ machine }: { machine: MachineView }) {
    const t = useVmT();
    if (machine.moving) return <span className="text-xs text-muted-foreground">{movingLabel(t, machine.moving)}</span>;
    if (machine.pausedIdle) return <span className="text-xs text-muted-foreground">{t("machines.pausedIdle")}</span>;
    if (!machine.pausesAt) return null;
    // The check runs every minute, so the last one is already on its way.
    const soon = Date.parse(machine.pausesAt) - Date.now() < 60_000;
    return (
        <span className="text-xs text-muted-foreground">
            {t(soon ? "machines.pausesSoon" : "machines.pauses")} {!soon && <hostUi.relativeTime.RelativeTime iso={machine.pausesAt} tense="future" />}
        </span>
    );
}

function MachineRow({ row, busy, showConnection, menu }: { row: Row; busy: string | undefined; showConnection: boolean; menu: MenuAction[] }) {
    const t = useVmT();
    const { connection, machine } = row;
    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>
                <tr className="border-t border-border">
                    <td className="max-w-[260px] px-3 py-2">
                        <button type="button" className="block max-w-full truncate font-medium hover:underline" title={machine.name} onClick={menu[0]!.run}>
                            {machine.name}
                        </button>
                        {machine.image && (
                            <span className="block truncate text-xs text-muted-foreground" title={machine.image}>
                                {machine.image}
                            </span>
                        )}
                    </td>
                    <td className="px-3 py-2">
                        <div className="flex flex-col items-start gap-1">
                            <StateBadge machine={machine} busy={busy} />
                            {!busy && <PausesIn machine={machine} />}
                        </div>
                    </td>
                    <td className="px-3 py-2">{t(machine.kind === "virtual-machine" ? "machines.vm" : "machines.container")}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                        {t("machines.sizeValue", { cpus: machine.cpus ?? "-", memory: machine.memoryMiB ? Math.round(machine.memoryMiB / 102.4) / 10 : "-" })}
                    </td>
                    {showConnection && (
                        <td className="max-w-[180px] truncate px-3 py-2 text-muted-foreground" title={connection.name}>
                            {connection.name}
                        </td>
                    )}
                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{machine.createdAt ? <hostUi.relativeTime.RelativeTime iso={machine.createdAt} /> : "-"}</td>
                    <td className="px-3 py-2 text-right">
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="sm" aria-label={t("machines.actions", { name: machine.name })} disabled={Boolean(busy)}>
                                    <MoreHorizontal className="size-4 shrink-0" />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                {menu.map((one) => (
                                    <DropdownMenuItem key={one.key} onSelect={one.run}>
                                        <one.icon className="size-4 shrink-0" />
                                        {one.label}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </td>
                </tr>
            </ContextMenuTrigger>
            <ContextMenuContent>
                {menu.map((one) => (
                    <ContextMenuItem key={one.key} disabled={Boolean(busy) && one.key !== "open"} onSelect={one.run}>
                        <one.icon className="size-4 shrink-0" />
                        {one.label}
                    </ContextMenuItem>
                ))}
            </ContextMenuContent>
        </ContextMenu>
    );
}

/** Incus's state word, in the reader's language where it is one Polaris knows. */
export function statusLabel(t: ReturnType<typeof useVmT>, status: string): string {
    const known = (["running", "stopped", "frozen", "error", "starting", "stopping"] as const).find((one) => one === status.toLowerCase());
    return known ? t(`status.${known}`) : status;
}
