/**
 * Which engine a server really deploys with.
 *
 * Servers used to be recorded as swarms the moment they were added, though nothing made
 * them one: a stack is refused by a server that manages no swarm, and by one whose edge
 * is on an ordinary network, which is the one Polaris prepares. Everything that asks
 * for a server of one's own - moving a service without a cut, a server standing by,
 * copies - refused them for it too.
 *
 * So a server recorded that way is asked, and goes back to plain compose unless it is a
 * swarm that can hold what Polaris deploys, or already does.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { onServer } from "./server-space";
import { quoteArg } from "@polaris/deploy";

/** One line each: whether it manages a swarm, where its network reaches, and one service
 *  of ours it runs. The first is empty when its engine does not answer. */
export function engineQuestion(proxyNetwork: string): string {
    const network = quoteArg(proxyNetwork);
    return [
        `echo "manager=$(docker info --format '{{.Swarm.ControlAvailable}}' 2>/dev/null)"`,
        `echo "scope=$(docker network inspect ${network} --format '{{.Scope}}' 2>/dev/null)"`,
        `echo "service=$(docker service ls --format '{{.Name}}' 2>/dev/null | grep -m 1 '^polaris-')"`
    ].join("; ");
}

/** What a server answered: `compose`, `swarm`, or null when it did not say. */
export function engineOf(said: string | null): "compose" | "swarm" | null {
    const read = (key: string) =>
        new RegExp(`^${key}=(.*)$`, "m").exec(said ?? "")?.[1]?.trim() ?? "";
    const manager = read("manager");
    if (manager !== "true" && manager !== "false") return null;
    if (manager === "false") return "compose";
    return read("scope") === "swarm" || read("service") !== "" ? "swarm" : "compose";
}

/** Ask every server recorded as a swarm. Answers how many were put right. */
export async function settleEngines(): Promise<number> {
    const rows = await prisma.deployTarget.findMany({
        where: { kind: "host", runtime: "swarm", hostId: { not: null } },
        select: { id: true, hostId: true, proxyNetwork: true }
    });
    const settled = await Promise.all(
        rows.map(async (row) => {
            const said = await onServer(row.hostId!, engineQuestion(row.proxyNetwork));
            if (engineOf(said) !== "compose") return 0;
            const { count } = await prisma.deployTarget.updateMany({
                where: { id: row.id, runtime: "swarm" },
                data: { runtime: "compose" }
            });
            return count;
        })
    );
    return settled.reduce((sum: number, one) => sum + one, 0);
}
