/**
 * One mirror of Docker Hub for every server Polaris deploys to, so a deploy does not
 * stop on Docker Hub's download limits.
 *
 * None unless an administrator chose one, and no server is touched until then. Each
 * server keeps what it was last found with; a new one, or one that did not answer, is
 * brought along by the hourly pass.
 *
 * Server-only.
 */

import { z } from "zod";
import { inBatches } from "@/lib/chat/bounded";
import { MIRROR_SCRIPT } from "./mirror-script";
import { HostdClient } from "@polaris/hostd-client";
import { getLocalServerName } from "@/lib/local-server";
import { hostCommand } from "@/lib/overload-guard/upkeep";
import { upkeepDue } from "@/lib/overload-guard/report";
import { getSetting, setSetting } from "@/lib/setting-store";
import { LOCAL_MACHINE } from "@/lib/deploy/image-store-lock";
import { onServer, serversWithDeployments } from "@/lib/deploy/server-space";
import { MIRROR_STATES, mirrorSchema, parseMirror, type MirrorView } from "./mirror-form";

const KEY = "deploy.registryMirror";
/** How many servers are changed at once. */
const AT_ONCE = 4;

const recordSchema = z.object({
    found: z.enum(MIRROR_STATES).nullable(),
    triedAt: z.number(),
    /** The address it was last settled with, "" for none; null while it is not. */
    settled: z.string().nullable()
});
type MirrorRecord = z.infer<typeof recordSchema>;
const NONE: MirrorRecord = { found: null, triedAt: 0, settled: null };

export async function readMirror(): Promise<string | null> {
    const parsed = mirrorSchema.safeParse((await getSetting(KEY)) ?? "");
    return parsed.success ? parsed.data : null;
}

async function recordOf(machine: string): Promise<MirrorRecord> {
    const raw = await getSetting(`${KEY}.${machine}`);
    if (!raw) return NONE;
    try {
        const parsed = recordSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : NONE;
    } catch {
        return NONE;
    }
}

async function run(machine: string, mirror: string | null) {
    if (machine !== LOCAL_MACHINE) {
        const words = ["/bin/sh", "-c", MIRROR_SCRIPT, "polaris", ...(mirror ? [mirror] : [])];
        const said = await onServer(machine, hostCommand(words));
        return said === null ? null : parseMirror(said);
    }
    const answer = await new HostdClient()
        .hostSecurity("mirror-set", mirror ? { mirror } : {})
        .catch(() => null);
    return answer === null || typeof answer === "string" ? null : parseMirror(answer.output);
}

/** Bring one server to the mirror that is chosen. False when it did not answer. */
async function settle(machine: string, mirror: string | null, now: number): Promise<boolean> {
    const found = await run(machine, mirror);
    const kept = await recordOf(machine);
    // Chosen again while the script ran: this answer is about the one before.
    if ((await readMirror()) !== mirror) return found !== null;
    const record: MirrorRecord = {
        found: found ?? kept.found,
        triedAt: now,
        settled: found === null ? null : (mirror ?? "")
    };
    await setSetting(`${KEY}.${machine}`, JSON.stringify(record));
    return found !== null;
}

const machines = async () => [
    { id: LOCAL_MACHINE, name: null as string | null },
    ...(await serversWithDeployments())
];

/** Bring along every server that is due. Returns how many answered. */
export async function sweepMirror(now = Date.now(), all = false): Promise<number> {
    const mirror = await readMirror();
    const due: string[] = [];
    for (const { id } of await machines()) {
        const kept = await recordOf(id);
        // Never touched, and nothing to put there.
        if (!mirror && kept.triedAt === 0) continue;
        const record = { wanted: true, found: null, triedAt: kept.triedAt, build: kept.settled };
        if (all || upkeepDue(record, mirror ?? "", now)) due.push(id);
    }
    const answered = await inBatches(due, AT_ONCE, (id) => settle(id, mirror, now));
    return answered.filter(Boolean).length;
}

/** Start on every server now, without making anybody wait for it. */
function applyEverywhere(): void {
    void sweepMirror(Date.now(), true).catch((error: unknown) =>
        console.error("polaris: the Docker Hub mirror could not be put on the servers:", error)
    );
}

export async function chooseMirror(mirror: string | null): Promise<void> {
    for (const { id } of await machines()) {
        const kept = await recordOf(id);
        // Asked of every server at once, so none reads as settled with the last one.
        if (mirror || kept.triedAt > 0)
            await setSetting(
                `${KEY}.${id}`,
                JSON.stringify({ found: null, triedAt: Date.now(), settled: null })
            );
    }
    await setSetting(KEY, mirror ?? "");
    applyEverywhere();
}

export async function retryMirror(): Promise<void> {
    await chooseMirror(await readMirror());
}

/** How long a server is "on its way" before it counts as not answering. */
const PATIENCE_MS = 90_000;

export async function mirrorView(now = Date.now()): Promise<MirrorView> {
    const [mirror, list, localName] = await Promise.all([
        readMirror(),
        machines(),
        getLocalServerName()
    ]);
    if (!mirror) return { mirror, servers: [] };
    const servers = await Promise.all(
        list.map(async ({ id, name }) => {
            const kept = await recordOf(id);
            const state =
                kept.settled === mirror && kept.found
                    ? kept.found
                    : now - kept.triedAt < PATIENCE_MS || kept.triedAt === 0
                      ? ("waiting" as const)
                      : ("silent" as const);
            return { id, name: id === LOCAL_MACHINE ? localName : name, state };
        })
    );
    return { mirror, servers };
}
