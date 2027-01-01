/**
 * What Polar's local models screen reads in one request: the servers to pick
 * from, the chosen one's models and what each is doing, its downloads, and
 * the reader's presets. Polled by the screen through a route, never a server
 * action.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import { listHosts } from "@/lib/host-service";
import { listEngines } from "@/lib/polar/server-models/service";
import { runtimeView, type ServerRuntimeView } from "./runtime";
import { downloadsOn, type DownloadView } from "./downloads";
import { listPresets, type PresetView } from "./presets";

export interface ScreenServer {
    readonly serverId: string;
    /** Null for this machine: the screen names it in the reader's words. */
    readonly name: string | null;
    readonly engine: "none" | "installing" | "running" | "stopped" | "failed";
}

export interface LocalModelsScreen {
    readonly admin: boolean;
    readonly servers: readonly ScreenServer[];
    readonly serverId: string | null;
    readonly view: ServerRuntimeView | null;
    readonly downloads: readonly DownloadView[];
    readonly presets: readonly PresetView[];
}

const engineState = (status: string): ScreenServer["engine"] =>
    status === "running" ? "running" : status === "installing" ? "installing" : status === "failed" ? "failed" : "stopped";

/** The servers the reader may pick: for an administrator every server of theirs, for anybody else those running a model server. */
export async function screenServers(userId: string, admin: boolean): Promise<ScreenServer[]> {
    const engines = await listEngines();
    const byServer = new Map(engines.map((engine) => [engine.serverId, engine]));
    if (!admin) {
        return engines
            .filter((engine) => engine.status === "running")
            .map((engine) => ({ serverId: engine.serverId, name: engine.serverId === core.LOCAL_SERVER_ID ? null : engine.serverName, engine: "running" as const }));
    }
    const hosts = await listHosts(userId);
    const listed: ScreenServer[] = [
        { serverId: core.LOCAL_SERVER_ID, name: null, engine: byServer.has(core.LOCAL_SERVER_ID) ? engineState(byServer.get(core.LOCAL_SERVER_ID)!.status) : "none" },
        ...hosts.slice(0, 500).map((host) => ({
            serverId: host.id,
            name: host.name,
            engine: byServer.has(host.id) ? engineState(byServer.get(host.id)!.status) : ("none" as const)
        }))
    ];
    // A model server another administrator turned on, on a server not theirs, is still this deployment's.
    for (const engine of engines) {
        if (!listed.some((server) => server.serverId === engine.serverId)) {
            listed.push({ serverId: engine.serverId, name: engine.serverName, engine: engineState(engine.status) });
        }
    }
    return listed;
}

/** A server's view with only the models this person may use. */
async function sharedWith(userId: string, view: ServerRuntimeView): Promise<ServerRuntimeView> {
    const [{ polarAccessFor }, { modelGate }] = await Promise.all([
        import("@/lib/polar/access"),
        import("@/lib/polar/server-models/model-access")
    ]);
    const allowed = await modelGate(userId, await polarAccessFor(userId));
    return { ...view, models: view.models.filter((model) => allowed(view.engineId, model.tag)) };
}

/** The whole screen for one reader and, when given and theirs to pick, one server. */
export async function localModelsScreen(userId: string, admin: boolean, requested: string | null): Promise<LocalModelsScreen> {
    const [servers, presets] = await Promise.all([screenServers(userId, admin), listPresets(userId)]);
    const serverId =
        servers.find((server) => server.serverId === requested)?.serverId ??
        servers.find((server) => server.engine === "running")?.serverId ??
        servers[0]?.serverId ??
        null;
    const read = serverId ? await runtimeView(serverId, admin).catch(() => null) : null;
    const view = read && !admin ? await sharedWith(userId, read) : read;
    const downloads = admin && view ? await downloadsOn(view.engineId) : [];
    return { admin, servers, serverId, view, downloads, presets };
}
