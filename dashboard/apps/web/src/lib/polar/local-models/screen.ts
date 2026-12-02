/**
 * What Polar's local models screen reads in one request: the machines to pick
 * from (the deployment's servers and the reader's own paired computers), the
 * chosen one's models and what each is doing, its downloads, and the reader's
 * presets. Polled by the screen through a route, never a server action.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import { listHosts } from "@/lib/host-service";
import { listEngines } from "@/lib/polar/server-models/service";
import { runtimeView, type ServerRuntimeView } from "./runtime";
import { downloadsOn, type DownloadView } from "./downloads";
import { listPresets, type PresetView } from "./presets";
import { computerTargetId, readTarget } from "./targets";
import { listComputers, type ComputerView, type LocalModelsView } from "@/lib/computers/computer-service";

export interface ScreenServer {
    /** A server's id, or `computer:<runner id>` for one of the reader's computers (`targets.ts`). */
    readonly serverId: string;
    /** Null for this machine: the screen names it in the reader's words. */
    readonly name: string | null;
    readonly engine: "none" | "installing" | "running" | "stopped" | "failed";
    /** A server of the deployment, or a computer paired through the desktop app. */
    readonly kind: "server" | "computer";
    /** For a computer: its runner id, so the desktop app can tell which one it is. */
    readonly runnerId: string | null;
    /** For a computer: whether its app is connected now. A server is always true. */
    readonly online: boolean;
}

/** The chosen computer, as its runner last reported it. */
export interface ScreenComputer {
    readonly id: string;
    readonly name: string;
    readonly online: boolean;
    readonly platform: string | null;
    readonly local: LocalModelsView;
}

export interface LocalModelsScreen {
    readonly admin: boolean;
    readonly servers: readonly ScreenServer[];
    readonly serverId: string | null;
    readonly view: ServerRuntimeView | null;
    /** Set when the chosen machine is one of the reader's computers; `view` is null then. */
    readonly computer: ScreenComputer | null;
    readonly downloads: readonly DownloadView[];
    readonly presets: readonly PresetView[];
}

const engineState = (status: string): ScreenServer["engine"] =>
    status === "running" ? "running" : status === "installing" ? "installing" : status === "failed" ? "failed" : "stopped";

const serverEntry = (serverId: string, name: string | null, engine: ScreenServer["engine"]): ScreenServer => ({ serverId, name, engine, kind: "server", runnerId: null, online: true });

/** A computer's state in the list: the runtime Polaris installed there, or
 *  any model server its runner found running on it. Pure. */
export function computerEntry(computer: ComputerView): ScreenServer {
    const install = computer.localModels?.install ?? null;
    const serving = (computer.localModels?.servers.length ?? 0) > 0;
    const runtimeJob = install?.jobs.find((job) => job.kind === "runtime") ?? null;
    const installing = runtimeJob !== null && runtimeJob.step !== "done" && runtimeJob.step !== "failed" && runtimeJob.step !== "paused";
    const engine: ScreenServer["engine"] = !computer.online
        ? "stopped"
        : installing
          ? "installing"
          : serving || install?.runtime?.running
            ? "running"
            : install?.runtime
              ? "stopped"
              : runtimeJob?.step === "failed"
                ? "failed"
                : "none";
    return { serverId: computerTargetId(computer.id), name: computer.name, engine, kind: "computer", runnerId: computer.id, online: computer.online };
}

/** The servers the reader may pick: for an administrator every server of theirs, for anybody else those running a model server. */
export async function screenServers(userId: string, admin: boolean): Promise<ScreenServer[]> {
    const engines = await listEngines();
    const byServer = new Map(engines.map((engine) => [engine.serverId, engine]));
    if (!admin) {
        return engines
            .filter((engine) => engine.status === "running")
            .map((engine) => serverEntry(engine.serverId, engine.serverId === core.LOCAL_SERVER_ID ? null : engine.serverName, "running"));
    }
    const hosts = await listHosts(userId);
    const listed: ScreenServer[] = [
        serverEntry(core.LOCAL_SERVER_ID, null, byServer.has(core.LOCAL_SERVER_ID) ? engineState(byServer.get(core.LOCAL_SERVER_ID)!.status) : "none"),
        ...hosts.slice(0, 500).map((host) => serverEntry(host.id, host.name, byServer.has(host.id) ? engineState(byServer.get(host.id)!.status) : "none"))
    ];
    // A model server another administrator turned on, on a server not theirs, is still this deployment's.
    for (const engine of engines) {
        if (!listed.some((server) => server.serverId === engine.serverId)) {
            listed.push(serverEntry(engine.serverId, engine.serverName, engineState(engine.status)));
        }
    }
    return listed;
}

/**
 * The whole screen for one reader and, when given and theirs to pick, one
 * machine. `computers` adds the reader's own paired computers (it takes the
 * permission that pairs them, `agents.manage`); never anybody else's.
 */
export async function localModelsScreen(userId: string, admin: boolean, requested: string | null, computers = false): Promise<LocalModelsScreen> {
    const [servers, presets, owned] = await Promise.all([
        screenServers(userId, admin),
        listPresets(userId),
        computers ? listComputers(userId).catch(() => [] as ComputerView[]) : Promise.resolve([] as ComputerView[])
    ]);
    // A computer whose app cannot serve models is not a place to run them.
    const withModels = owned.filter((computer) => computer.localModels !== null);
    const listed = [...servers, ...withModels.map(computerEntry)];
    const serverId =
        listed.find((server) => server.serverId === requested)?.serverId ??
        servers.find((server) => server.engine === "running")?.serverId ??
        listed[0]?.serverId ??
        null;
    const target = readTarget(serverId);
    const chosen = target?.kind === "computer" ? withModels.find((computer) => computer.id === target.id) : undefined;
    if (chosen?.localModels) {
        const computer: ScreenComputer = { id: chosen.id, name: chosen.name, online: chosen.online, platform: chosen.platform, local: chosen.localModels };
        return { admin, servers: listed, serverId, view: null, computer, downloads: [], presets };
    }
    const view = serverId && target?.kind === "server" ? await runtimeView(serverId, admin).catch(() => null) : null;
    const downloads = admin && view ? await downloadsOn(view.engineId) : [];
    return { admin, servers: listed, serverId, view, computer: null, downloads, presets };
}
