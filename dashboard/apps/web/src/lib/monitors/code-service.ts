/**
 * Writing every monitor out as YAML and reading a document back in. For whoever
 * runs monitors only: a document names private addresses and request bodies.
 *
 * Server-only.
 */

import * as code from "./code";
import { prisma } from "@polaris/db";
import { saveMonitor } from "./service";
import { MonitorRefusal, readableWhere, type MonitorAccess } from "./access";

export async function exportMonitors(access: MonitorAccess): Promise<string> {
    if (!access.manager) throw new MonitorRefusal("notAllowed");
    const rows = await prisma.statusCheck.findMany({
        where: readableWhere(access),
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: code.MAX_MONITORS
    });
    return code.toYaml(rows);
}

export interface ImportedMonitors {
    readonly created: number;
    readonly updated: number;
    readonly refused: string[];
}

/** Creates what is new and updates what has the same kind and name. Nothing is
 *  ever deleted. */
export async function importMonitors(
    access: MonitorAccess,
    text: string
): Promise<ImportedMonitors> {
    if (!access.manager) throw new MonitorRefusal("notAllowed");
    const document = code.fromYaml(text);
    if (!document) throw new MonitorRefusal("invalid");
    const stored = await prisma.statusCheck.findMany({
        where: readableWhere(access),
        select: { id: true, kind: true, name: true, target: true, headers: true },
        take: 5000
    });
    const known = new Map(stored.map((row) => [code.monitorKey(row), row]));
    let created = 0;
    let updated = 0;
    for (const monitor of document.monitors) {
        const match = known.get(code.monitorKey(monitor));
        const input =
            match && monitor.kind === "http"
                ? { ...monitor, headers: code.keepSecrets(monitor.headers, match.headers) }
                : monitor;
        const saved = await saveMonitor(access, match?.id ?? null, input);
        if (match) updated += 1;
        else {
            created += 1;
            known.set(code.monitorKey(monitor), {
                id: saved.id,
                kind: monitor.kind,
                name: monitor.name,
                target: "target" in monitor ? monitor.target : "",
                headers: ""
            });
        }
    }
    return { created, updated, refused: document.refused };
}
