/**
 * What the machine panel shows: where the session runs, what it is using, its
 * ports and what can be done with it. Read only while the panel is open, and
 * never wakes a paused machine.
 *
 * Server-only.
 */

import { machineDb } from "./db";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { SIZE_CHOICES } from "./size";
import { sessionShape } from "./shape";
import { sharedPreviewsOn } from "./settings";
import { listShares, type ShareView } from "./share";
import type { Shape, SizeChoice } from "./size";
import { containerPorts } from "../session-ports";
import { sessionLimits } from "../session-capacity";
import { previewBase } from "../session-preview-link";
import { sessionPreviewPorts } from "../session-preview";
import { inspectMachine, machineStats, machineSupported } from "./engine";

export interface MachinePort {
    readonly port: number;
    readonly href: string;
}

export interface MachineView {
    readonly state: "running" | "paused" | "stopped" | "gone";
    /** The server's name, or null for the one Polaris runs on. */
    readonly server: string | null;
    /** The saved machine it was started from, or null for the standard one. */
    readonly builtFrom: string | null;
    readonly cpuPercent: number | null;
    readonly memoryBytes: number | null;
    readonly limit: Shape;
    readonly ceiling: Shape;
    readonly size: { readonly size: SizeChoice; readonly cpus: number | null; readonly memoryMb: number | null };
    readonly diskBytes: number | null;
    readonly runningSeconds: number | null;
    readonly ports: readonly MachinePort[];
    /** Links handed to other people, and whether a new one may be made. */
    readonly sharing: { readonly allowed: boolean; readonly links: readonly ShareView[] };
    readonly can: { readonly pause: boolean; readonly resize: boolean; readonly save: boolean };
}

export type MachineAnswer =
    | { kind: "machine"; machine: MachineView }
    /** A computer or an SSH server: Polaris does not run that machine. */
    | { kind: "elsewhere"; place: "computer" | "host"; server: string | null }
    | { kind: "none" };

const DISK_TTL_MS = 60_000;
const DISK_MEMORY_MAX = 500;
const disks = new Map<string, { at: number; bytes: number | null }>();

/** Measuring walks the session's files, so it is asked once a minute. */
async function diskBytes(sessionId: string, hostId: string | null, name: string, now: number): Promise<number | null> {
    const held = disks.get(sessionId);
    if (held && now - held.at < DISK_TTL_MS) return held.bytes;
    const [seen, ports] = await Promise.all([
        inspectMachine(hostId, name, { size: true }).catch(() => null),
        containerPorts(hostId)
    ]);
    let files: number | null = null;
    try {
        files = (await ports.diskUsage?.(name, "/session")) ?? null;
    } finally {
        await Promise.resolve(ports.dispose?.()).catch(() => undefined);
    }
    const written = seen?.writableBytes ?? null;
    const bytes = files === null && written === null ? null : (files ?? 0) + (written ?? 0);
    if (disks.size >= DISK_MEMORY_MAX) disks.delete(disks.keys().next().value!);
    disks.set(sessionId, { at: now, bytes });
    return bytes;
}

/** Time awake since the start: what it slept is not time it ran. Pure. */
export function runningSeconds(
    startedAt: Date | null,
    pausedAt: Date | null,
    pausedSeconds: number,
    now: Date
): number | null {
    if (!startedAt) return null;
    const until = (pausedAt ?? now).getTime();
    return Math.max(0, Math.round((until - startedAt.getTime()) / 1000) - pausedSeconds);
}

/** The panel for a session the caller was already found to have started. */
export async function machineView(sessionId: string, now = new Date()): Promise<MachineAnswer> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: {
            place: true,
            state: true,
            hostId: true,
            containerId: true,
            startedAt: true,
            host: { select: { name: true } }
        }
    });
    if (!row) return { kind: "none" };
    const server = row.host?.name ?? null;
    if (row.place === "computer" || row.place === "host") return { kind: "elsewhere", place: row.place, server };
    if (!row.containerId) return { kind: "none" };
    const name = row.containerId;
    const db = machineDb();
    const [supported, seen, own, limit, ceiling] = await Promise.all([
        machineSupported(row.hostId),
        inspectMachine(row.hostId, name),
        db.agentMachine?.findUnique({ where: { sessionId } }) ?? Promise.resolve(null),
        sessionShape(sessionId),
        sessionLimits()
    ]);
    const over = core.isSessionOver(row.state as core.AgentSessionState);
    if (!seen) return { kind: "none" };
    const running = seen.state === "running";
    const saved = own?.startedFromId
        ? await db.agentSavedMachine.findUnique({ where: { id: own.startedFromId } })
        : null;
    const [stats, disk, preview] = await Promise.all([
        running ? machineStats(row.hostId, name).catch(() => null) : null,
        running ? diskBytes(sessionId, row.hostId, name, now.getTime()).catch(() => null) : null,
        running && !over ? sessionPreviewPorts(sessionId) : null
    ]);
    const size = (SIZE_CHOICES as readonly string[]).includes(own?.size ?? "") ? (own?.size as SizeChoice) : "";
    const base = previewBase(sessionId);
    const [allowed, links] = await Promise.all([sharedPreviewsOn(), listShares(sessionId, now)]);
    return {
        kind: "machine",
        machine: {
            state: seen.state,
            server,
            builtFrom: saved?.name ?? null,
            cpuPercent: stats?.cpuPercent ?? null,
            memoryBytes: stats?.memoryBytes ?? null,
            // What the engine holds it to, which is what an older machine keeps
            // until it is resized.
            limit: { cpus: seen.cpus ?? limit.cpus, memoryMb: seen.memoryMb ?? limit.memoryMb },
            ceiling,
            size: { size: size ?? "", cpus: own?.cpus ?? null, memoryMb: own?.memoryMb ?? null },
            diskBytes: disk,
            runningSeconds: over ? null : runningSeconds(row.startedAt, own?.pausedAt ?? null, own?.pausedSeconds ?? 0, now),
            ports:
                preview?.kind === "ports"
                    ? preview.open.slice(0, 50).map((port) => ({ port, href: `${base}/${port}/` }))
                    : [],
            sharing: { allowed, links },
            can: {
                pause: supported && !over && seen.state !== "stopped",
                resize: supported && !over && seen.state !== "stopped",
                save: supported && seen.state !== "stopped"
            }
        }
    };
}
