"use client";

/**
 * One machine: what it uses, its snapshots, its console and, for Windows, the
 * license kept beside it. The console is the machine's screen (refreshed while
 * open), its console log, and - for a connection through one of the reader's
 * own enrolled servers - an interactive console in Polaris's terminal.
 */

import Link from "next/link";
import { useVmT } from "./i18n";
import { Button, Input } from "@polaris/ui";
import * as actions from "../actions/machines";
import { hostUi } from "@polaris/app-host/client";
import { PortsTab } from "./ports-tab";
import { CopyDialog } from "./copy-dialog";
import { SettingsTab } from "./settings-tab";
import { ActivityList } from "./activity-list";
import { CommandTab, FilesTab } from "./work-tabs";
import type { ConnectionView, MachineView } from "../lib/service";
import { useCallback, useEffect, useRef, useState } from "react";
import type { InstanceUsage, SnapshotSummary } from "../lib/engine/types";
import { objectName, kmsHost as kmsSchema, productKey as keySchema } from "../model/catalog";

type Tab = "usage" | "snapshots" | "command" | "files" | "screen" | "log" | "terminal" | "activity" | "ports" | "settings" | "license";

const SCREEN_MS = 2_000;
const USAGE_MS = 5_000;
/** How often an open console says somebody is there, well inside the shortest wait. */
const AWAKE_MS = 60_000;

export function bytesLabel(value: number | null): string {
    if (value === null) return "-";
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let size = value;
    let unit = 0;
    while (size >= 1024 && unit < units.length - 1) {
        size /= 1024;
        unit += 1;
    }
    return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

export function MachinePanel({ connection, instance, manage, backups, ports, onChanged }: { connection: ConnectionView; instance: MachineView; manage: boolean; backups: boolean; ports: boolean; onChanged: () => void }) {
    const t = useVmT();
    const ref = { connectionId: connection.id, name: instance.name };
    const vm = instance.kind === "virtual-machine";
    // Paused for lack of use, working in it brings it back.
    const reachable = instance.running || instance.pausedIdle;
    const tabs: Tab[] = [
        "usage",
        "snapshots",
        ...(manage ? (["command", "files"] as const) : []),
        ...(vm ? (["screen"] as const) : []),
        "log",
        ...(connection.console ? (["terminal"] as const) : []),
        // The server it is on is where it is reached from, so it has to be the reader's own.
        ...(ports && connection.console ? (["ports"] as const) : []),
        "activity",
        ...(manage ? (["settings", "license"] as const) : [])
    ];
    const [tab, setTab] = useState<Tab>("usage");
    const [error, setError] = useState<string | null>(null);

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div role="tablist" aria-label={instance.name} className="flex flex-wrap gap-1">
                {tabs.map((one) => (
                    <Button key={one} role="tab" aria-selected={tab === one} size="sm" variant={tab === one ? "secondary" : "ghost"} onClick={() => {
                            setError(null);
                            setTab(one);
                        }}>
                        {t(`panel.${one}`)}
                    </Button>
                ))}
            </div>
            {error && (
                <p role="alert" className="text-sm text-danger-ink">
                    {error}
                </p>
            )}
            {tab === "usage" && <UsageTab target={ref} running={instance.running} onError={setError} />}
            {tab === "snapshots" && <SnapshotsTab target={ref} manage={manage} backups={backups} onError={setError} onChanged={onChanged} />}
            {(tab === "command" || tab === "files") && !reachable && <p className="text-sm text-muted-foreground">{t("panel.needsRunning")}</p>}
            {tab === "command" && reachable && <CommandTab target={ref} onError={setError} />}
            {tab === "files" && reachable && <FilesTab target={ref} onError={setError} />}
            {tab === "activity" && <ActivityList connectionId={connection.id} instance={instance.name} onError={setError} />}
            {tab === "ports" && <PortsTab target={ref} running={instance.running} onError={setError} />}
            {tab === "settings" && <SettingsTab target={ref} machine={instance} onError={setError} onChanged={onChanged} />}
            {tab === "screen" && <ScreenTab target={ref} running={instance.running} onError={setError} />}
            {tab === "log" && <LogTab target={ref} onError={setError} />}
            {tab === "terminal" && <TerminalTab target={ref} />}
            {tab === "license" && <LicenseTab target={ref} onError={setError} />}
            {!connection.console && connection.hostId && <p className="text-xs text-muted-foreground">{t("panel.consoleOwnerOnly")}</p>}
            {!connection.hostId && <p className="text-xs text-muted-foreground">{t("panel.consoleNeedsServer")}</p>}
        </div>
    );
}

type Target = { connectionId: string; name: string };

function UsageTab({ target, running, onError }: { target: Target; running: boolean; onError: (error: string | null) => void }) {
    const t = useVmT();
    const [usage, setUsage] = useState<InstanceUsage | null>(null);
    const [cpu, setCpu] = useState<number | null>(null);
    const last = useRef<{ at: number; seconds: number } | null>(null);
    const read = useCallback(async () => {
        const answer = await actions.detailAction(target);
        if (!answer.ok) return onError(answer.error);
        onError(null);
        const now = Date.now();
        const seconds = answer.usage.cpuSeconds;
        if (seconds !== null && last.current) setCpu(Math.max(0, ((seconds - last.current.seconds) / ((now - last.current.at) / 1000)) * 100));
        last.current = seconds === null ? null : { at: now, seconds };
        setUsage(answer.usage);
    }, [target.connectionId, target.name]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => {
        void read();
        if (!running) return;
        const timer = window.setInterval(() => void read(), USAGE_MS);
        return () => window.clearInterval(timer);
    }, [read, running]);
    if (!usage) return <div className="h-24 animate-pulse rounded-md bg-muted" />;
    const rows: [string, string][] = [
        [t("usage.cpu"), cpu === null ? "-" : t("usage.cpuValue", { percent: cpu.toFixed(0) })],
        [t("usage.memory"), usage.memoryTotalBytes ? `${bytesLabel(usage.memoryBytes)} / ${bytesLabel(usage.memoryTotalBytes)}` : bytesLabel(usage.memoryBytes)],
        [t("usage.disk"), usage.diskTotalBytes ? `${bytesLabel(usage.diskBytes)} / ${bytesLabel(usage.diskTotalBytes)}` : bytesLabel(usage.diskBytes)],
        [t("usage.processes"), usage.processes === null || usage.processes < 0 ? "-" : String(usage.processes)],
        [t("usage.addresses"), usage.addresses.join(", ") || "-"]
    ];
    return (
        <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
            {rows.map(([label, value]) => (
                <div key={label} className="min-w-0 rounded-md border border-border p-2">
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className="flex items-center gap-1 truncate" title={value}>
                        <span className="truncate">{value}</span>
                        {label === t("usage.addresses") && usage.addresses[0] && <hostUi.copyButton.CopyButton value={usage.addresses[0]} />}
                    </dd>
                </div>
            ))}
        </dl>
    );
}

function SnapshotsTab({ target, manage, backups, onError, onChanged }: { target: Target; manage: boolean; backups: boolean; onError: (error: string | null) => void; onChanged: () => void }) {
    const t = useVmT();
    const [confirm, confirmDialog] = hostUi.confirmDialog.useConfirm();
    const [list, setList] = useState<SnapshotSummary[] | null>(null);
    const [name, setName] = useState("");
    const [working, setWorking] = useState(false);
    const [copying, setCopying] = useState<string | null>(null);
    const read = useCallback(async () => {
        const answer = await actions.detailAction(target);
        if (!answer.ok) return onError(answer.error);
        setList(answer.snapshots);
    }, [target.connectionId, target.name]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => void read(), [read]);
    const act = async (snapshot: string, action: "create" | "restore" | "delete") => {
        if (action !== "create") {
            const yes = await confirm({
                title: t(`snapshots.${action}Title`, { name: snapshot }),
                description: t(`snapshots.${action}Description`),
                confirmLabel: t(`snapshots.${action}`),
                danger: true
            });
            if (!yes) return;
        }
        setWorking(true);
        const answer = await actions.snapshotAction({ ...target, snapshot }, action);
        setWorking(false);
        if (!answer.ok) return onError(answer.error);
        onError(null);
        if (action === "create") setName("");
        await read();
        onChanged();
    };
    const valid = objectName.safeParse(name).success;
    return (
        <div className="flex flex-col gap-3">
            {backups && (
                <p className="text-sm text-muted-foreground">
                    {t("snapshots.elsewhere")}{" "}
                    <Link href={`/apps/backups?protect=${encodeURIComponent(target.name)}`} className="text-primary underline-offset-4 hover:underline">
                        {t("snapshots.backups")}
                    </Link>
                </p>
            )}
            {manage && (
                <div className="flex gap-2">
                    <Input value={name} onChange={(event) => setName(event.target.value)} placeholder={t("snapshots.namePlaceholder")} aria-label={t("snapshots.name")} />
                    <Button onClick={() => valid && void act(name.trim(), "create")} aria-disabled={!valid || working} disabled={working}>
                        {t("snapshots.create")}
                    </Button>
                </div>
            )}
            {list === null ? (
                <div className="h-16 animate-pulse rounded-md bg-muted" />
            ) : list.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("snapshots.empty")}</p>
            ) : (
                <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                    {list.map((snapshot) => (
                        <li key={snapshot.name} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                            <span className="min-w-0 flex-1 basis-32 truncate" title={snapshot.name}>
                                {snapshot.name}
                            </span>
                            {snapshot.createdAt && <hostUi.relativeTime.RelativeTime iso={snapshot.createdAt} />}
                            {manage && (
                                <>
                                    <Button size="sm" variant="outline" disabled={working} onClick={() => setCopying(snapshot.name)}>
                                        {t("snapshots.newMachine")}
                                    </Button>
                                    <Button size="sm" variant="outline" disabled={working} onClick={() => void act(snapshot.name, "restore")}>
                                        {t("snapshots.restore")}
                                    </Button>
                                    <Button size="sm" variant="ghost" disabled={working} onClick={() => void act(snapshot.name, "delete")}>
                                        {t("snapshots.delete")}
                                    </Button>
                                </>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {copying !== null && (
                <CopyDialog
                    target={target}
                    snapshot={copying}
                    onClose={() => setCopying(null)}
                    onCopied={() => {
                        setCopying(null);
                        onChanged();
                    }}
                />
            )}
            {confirmDialog}
        </div>
    );
}

function ScreenTab({ target, running, onError }: { target: Target; running: boolean; onError: (error: string | null) => void }) {
    const t = useVmT();
    const [image, setImage] = useState<string | null | undefined>(undefined);
    useEffect(() => {
        if (!running) return setImage(null);
        let live = true;
        const read = async () => {
            const answer = await actions.screenAction(target);
            if (!live) return;
            if (!answer.ok) return onError(answer.error);
            setImage(answer.image);
        };
        void read();
        const timer = window.setInterval(() => document.visibilityState === "visible" && void read(), SCREEN_MS);
        return () => {
            live = false;
            window.clearInterval(timer);
        };
    }, [target.connectionId, target.name, running]); // eslint-disable-line react-hooks/exhaustive-deps
    if (!running) return <p className="text-sm text-muted-foreground">{t("console.notRunning")}</p>;
    if (image === undefined) return <div className="aspect-video w-full animate-pulse rounded-md bg-muted" />;
    if (image === null) return <p className="text-sm text-muted-foreground">{t("console.noScreen")}</p>;
    return (
        <figure className="flex flex-col gap-1">
            <img src={image} alt={t("console.screenAlt", { name: target.name })} className="w-full rounded-md border border-border bg-black object-contain" />
            <figcaption className="text-xs text-muted-foreground">{t("console.screenHint")}</figcaption>
        </figure>
    );
}

function LogTab({ target, onError }: { target: Target; onError: (error: string | null) => void }) {
    const t = useVmT();
    const [log, setLog] = useState<string | null>(null);
    const read = useCallback(async () => {
        const answer = await actions.consoleLogAction(target);
        if (!answer.ok) return onError(answer.error);
        setLog(answer.log);
    }, [target.connectionId, target.name]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => void read(), [read]);
    return (
        <div className="flex flex-col gap-2">
            <div className="flex justify-end">
                <Button size="sm" variant="outline" onClick={() => void read()}>
                    {t("refresh")}
                </Button>
            </div>
            {log === null ? (
                <div className="h-40 animate-pulse rounded-md bg-muted" />
            ) : log.trim() === "" ? (
                <p className="text-sm text-muted-foreground">{t("console.emptyLog")}</p>
            ) : (
                <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border bg-muted p-3 text-xs">{log}</pre>
            )}
        </div>
    );
}

function TerminalTab({ target }: { target: Target }) {
    const t = useVmT();
    const [status, setStatus] = useState(t("console.connecting"));
    const { TerminalView } = hostUi.terminalView;
    // Somebody reading a console moves neither CPU nor network: say they are here.
    useEffect(() => {
        const timer = window.setInterval(() => document.visibilityState === "visible" && void actions.stayAwakeAction(target), AWAKE_MS);
        return () => window.clearInterval(timer);
    }, [target.connectionId, target.name]); // eslint-disable-line react-hooks/exhaustive-deps
    const transport: Parameters<typeof TerminalView>[0]["transport"] = (sink) => {
        let disposed = false;
        let socket: WebSocket | undefined;
        void (async () => {
            const answer = await actions.consoleTicketAction(target);
            if (disposed) return;
            if (!answer.ok) return setStatus(answer.error);
            const scheme = window.location.protocol === "https:" ? "wss" : "ws";
            const ws = new WebSocket(`${scheme}://${window.location.host}/api/deploy/ws`, answer.token);
            socket = ws;
            ws.binaryType = "arraybuffer";
            const sendSize = () => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ resize: sink.size() }));
            ws.onopen = () => {
                setStatus(t("console.connected"));
                sink.refit();
                sendSize();
            };
            ws.onmessage = (event) => sink.write(event.data instanceof ArrayBuffer ? new Uint8Array(event.data) : (event.data as string));
            ws.onclose = () => !disposed && setStatus(t("console.closed"));
            sink.input((data) => ws.readyState === WebSocket.OPEN && ws.send(data));
            sink.onResize(sendSize);
        })();
        return () => {
            disposed = true;
            socket?.close();
            sink.input(null);
        };
    };
    return (
        <div className="flex flex-col gap-2">
            <TerminalView transport={transport} transportKey={`${target.connectionId}:${target.name}`} label={target.name} status={status} height="h-96" />
            <p className="text-xs text-muted-foreground">{t("console.terminalHint")}</p>
        </div>
    );
}

function LicenseTab({ target, onError }: { target: Target; onError: (error: string | null) => void }) {
    const t = useVmT();
    const [loaded, setLoaded] = useState<{ productKey: string; kmsHost: string } | null>(null);
    const [productKey, setProductKey] = useState("");
    const [kmsHost, setKmsHost] = useState("");
    const [working, setWorking] = useState(false);
    useEffect(() => {
        void actions.licenseAction(target).then((answer) => {
            if (!answer.ok) return onError(answer.error);
            const next = { productKey: answer.productKey ?? "", kmsHost: answer.kmsHost ?? "" };
            setLoaded(next);
            setProductKey(next.productKey);
            setKmsHost(next.kmsHost);
        });
    }, [target.connectionId, target.name]); // eslint-disable-line react-hooks/exhaustive-deps
    if (!loaded) return <div className="h-24 animate-pulse rounded-md bg-muted" />;
    const keyOk = !productKey.trim() || keySchema.safeParse(productKey).success;
    const kmsOk = !kmsHost.trim() || kmsSchema.safeParse(kmsHost).success;
    const dirty = productKey !== loaded.productKey || kmsHost !== loaded.kmsHost;
    const save = async () => {
        if (!dirty || !keyOk || !kmsOk) return;
        setWorking(true);
        const answer = await actions.saveLicenseAction({ ...target, productKey: productKey.trim() || null, kmsHost: kmsHost.trim() || null });
        setWorking(false);
        if (!answer.ok) return onError(answer.error);
        onError(null);
        setLoaded({ productKey, kmsHost });
    };
    return (
        <div className="flex flex-col gap-3 text-sm">
            <p className="text-muted-foreground">{t("windows.licenseHint")}</p>
            <label className="flex flex-col gap-1">
                <span>{t("windows.productKey")}</span>
                <div className="flex gap-2">
                    <Input value={productKey} onChange={(event) => setProductKey(event.target.value)} autoComplete="off" aria-invalid={!keyOk} />
                    {loaded.productKey && <hostUi.copyButton.CopyButton value={loaded.productKey} />}
                </div>
                {!keyOk && <span className="text-danger-ink">{t("create.productKeyRule")}</span>}
            </label>
            <label className="flex flex-col gap-1">
                <span>{t("windows.kmsHost")}</span>
                <Input value={kmsHost} onChange={(event) => setKmsHost(event.target.value)} aria-invalid={!kmsOk} />
                {!kmsOk && <span className="text-danger-ink">{t("create.kmsRule")}</span>}
            </label>
            <p className="text-xs text-muted-foreground">{t("windows.activation")}</p>
            <div className="flex justify-end">
                <Button onClick={() => void save()} aria-disabled={!dirty || !keyOk || !kmsOk || working} disabled={working}>
                    {t("save")}
                </Button>
            </div>
        </div>
    );
}
