/**
 * How the edge reaches a service that runs more than one copy.
 *
 * On plain compose every copy is a container of its own - the first under the
 * service's own name, the others after it (see `replicaNames`) - so the edge is
 * given each by name and balances between them itself, pinning a visitor to one
 * when the service asks and leaving out one that fails its health path. Swarm
 * spreads its own replicas behind one name and one published port, so it is
 * routed the way a single copy is.
 *
 * The names are those of the release serving it (`edgeDialName`): a release
 * started beside the one it replaces is written into the route only once it is
 * promoted, so the edge never balances onto a copy that has not proved it serves.
 */

import { z } from "zod";
import type { AppRoute } from "./router";
import { replicaNames } from "@polaris/deploy";
import type { AppEdgeConfig } from "@polaris/core";

/**
 * Every copy of a service that runs more than one on plain compose, by name, or
 * nothing.
 *
 * As many as the release serving it was started with (`serving`), where that was
 * recorded, rather than the count it is set to: a new count is only running once
 * the release that carries it is, and until then a name for a copy that does not
 * exist yet would be a share of the traffic sent nowhere.
 */
export function copiesOf(
    app: { replicas: number; target: { runtime: string } },
    name: string,
    serving?: { readonly replicas: number | null }
): string[] | undefined {
    const count = serving?.replicas ?? app.replicas;
    return count > 1 && app.target.runtime !== "swarm" ? replicaNames(name, count) : undefined;
}

/** The route fields that spread a service over its copies, with the balancing it
 *  asked for; nothing for a single copy. */
export function balancedOver(
    copies: readonly string[] | undefined,
    edge: AppEdgeConfig | undefined
): Pick<AppRoute, "dialHosts" | "sticky" | "healthPath"> {
    if (!copies || copies.length <= 1) return {};
    return {
        dialHosts: copies,
        sticky: edge?.balancing?.sticky === true,
        ...(edge?.balancing?.healthPath ? { healthPath: edge.balancing.healthPath } : {})
    };
}

const serverCopiesSchema = z.object({
    /** Whether the server may change the number yet. */
    live: z.boolean(),
    /** The ports its edge can be led to through the server's own list. */
    ports: z.array(z.number().int().min(1).max(65_535))
});
export type ServerCopies = z.infer<typeof serverCopiesSchema>;

/** A release's `serverCopies`: null while Polaris keeps its copies. */
export function parseServerCopies(raw: string | null | undefined): ServerCopies | null {
    if (!raw) return null;
    try {
        return serverCopiesSchema.safeParse(JSON.parse(raw)).data ?? null;
    } catch {
        return null;
    }
}

/**
 * What a route names when the service's own server keeps its copies: the entry that
 * server writes for its edge, so neither has to know what the other changed. Nothing
 * for a port it has not written yet, which is led to the copies known here.
 */
export function copiesEntryName(
    name: string,
    port: number,
    serving: { readonly serverCopies?: string | null } | undefined
): string | undefined {
    const held = parseServerCopies(serving?.serverCopies);
    return held?.ports.includes(port) ? `copies-${name}-${port}` : undefined;
}
