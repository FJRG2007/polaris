/**
 * What each server among a person's places measured of the answers it gave, per
 * repository. A computer reports none.
 *
 * Server-only.
 */

import type { DownloadTarget } from "./targets";

export type Speeds = Map<string, { tokensPerSecond: number; answers: number }>;

/** Per server target ("server:<id>"), what its engine measured of each repository. */
export async function measuredSpeeds(
    targets: readonly DownloadTarget[]
): Promise<Map<string, Speeds>> {
    const servers = targets.filter((target) => target.kind === "server");
    if (servers.length === 0) return new Map();
    const [service, runtime] = await Promise.all([
        import("@/lib/polar/server-models/service"),
        import("./runtime")
    ]);
    const engines = await service.listEngines();
    const out = new Map<string, Speeds>();
    for (const server of servers) {
        const engine = engines.find((entry) => entry.serverId === server.id);
        if (engine) out.set(`server:${server.id}`, runtime.repoSpeeds(engine.id));
    }
    return out;
}
