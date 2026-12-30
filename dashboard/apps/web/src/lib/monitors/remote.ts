/**
 * Runs a monitor from each of its places and records what each saw. A server is
 * reached over its own SSH connection, as the monitor's author, so only their
 * own servers are ever used.
 *
 * Server-only.
 */

import { probe } from "./probe";
import { prisma } from "@polaris/db";
import { evaluate, type CheckOutcome, type CheckSpec } from "./checks";
import { combine, LOCAL, readRemote, remoteCommand } from "./locations";

const MAX_OUTPUT = 4 * 1024;
/** What connecting may add to the check's own timeout. */
const CONNECT_MS = 8000;

async function onServer(
    spec: CheckSpec,
    hostId: string,
    ownerId: string
): Promise<CheckOutcome | null> {
    const { getHostConnection } = await import("@/lib/host-service");
    const { execCommand, openSshClient } = await import("@polaris/ssh");
    const connection = await getHostConnection(hostId, ownerId);
    const client = await openSshClient({
        host: connection.address,
        port: connection.port,
        username: connection.username,
        auth: connection.auth,
        pinnedHostKey: connection.hostKey
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        let output = "";
        const keep = (chunk: Buffer) => {
            if (output.length < MAX_OUTPUT) output += chunk.toString("utf8");
        };
        const late = new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), spec.timeoutMs + CONNECT_MS);
        });
        const run = execCommand(client, remoteCommand(spec), { onStdout: keep });
        run.catch(() => undefined);
        const ended = await Promise.race([run, late]);
        return ended ? readRemote(spec, ended.code ?? 1, output) : null;
    } finally {
        if (timer) clearTimeout(timer);
        client.end();
    }
}

/** Asks every place, records each, and answers how they add up. A server that
 *  cannot be reached says nothing rather than "down". */
export async function observe(
    checkId: string,
    spec: CheckSpec,
    locations: readonly string[],
    ownerId: string,
    at = new Date()
): Promise<CheckOutcome | null> {
    const seen = await Promise.all(
        locations.map(async (place) => {
            try {
                const outcome =
                    place === LOCAL
                        ? evaluate(spec, await probe(spec))
                        : await onServer(spec, place, ownerId);
                return { place, outcome };
            } catch (caught) {
                console.warn(
                    `[monitors] ${checkId} not checked from ${place}:`,
                    (caught as Error).message
                );
                return { place, outcome: null };
            }
        })
    );
    await prisma.monitorPlaceSample.createMany({
        data: seen.flatMap(({ place, outcome }) =>
            outcome
                ? [
                      {
                          checkId,
                          place,
                          at,
                          ok: outcome.ok,
                          latencyMs: outcome.latencyMs,
                          error: outcome.error
                      }
                  ]
                : []
        )
    });
    return combine(seen.map((entry) => entry.outcome));
}

export interface PlaceFigure {
    readonly place: string;
    /** The server's name; empty for this Polaris. */
    readonly name: string;
    readonly ok: boolean | null;
    readonly lastLatencyMs: number | null;
    /** Mean of the successful runs over the last 24 hours. */
    readonly averageMs: number | null;
}

/** How each place of a monitor has seen it over the day kept. */
export async function placeFigures(
    checkId: string,
    locations: readonly string[]
): Promise<PlaceFigure[]> {
    if (locations.length === 0) return [];
    const [hosts, means, latest] = await Promise.all([
        prisma.host.findMany({
            where: { id: { in: locations.filter((place) => place !== LOCAL) } },
            select: { id: true, name: true }
        }),
        prisma.monitorPlaceSample.groupBy({
            by: ["place"],
            where: { checkId, ok: true },
            _avg: { latencyMs: true }
        }),
        Promise.all(
            locations.map((place) =>
                prisma.monitorPlaceSample.findFirst({
                    where: { checkId, place },
                    orderBy: { at: "desc" },
                    select: { ok: true, latencyMs: true }
                })
            )
        )
    ]);
    return locations.map((place, index) => {
        const mean = means.find((row) => row.place === place)?._avg.latencyMs;
        return {
            place,
            name: hosts.find((row) => row.id === place)?.name ?? "",
            ok: latest[index]?.ok ?? null,
            lastLatencyMs: latest[index]?.latencyMs ?? null,
            averageMs: mean === null || mean === undefined ? null : Math.round(mean)
        };
    });
}
