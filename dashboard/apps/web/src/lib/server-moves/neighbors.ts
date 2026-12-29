/**
 * Who a service talks to by a name only its own server knows.
 *
 * A database's container name and `<name>.polaris.internal` answer on one machine's
 * networks and nowhere else, so a service started on another server alone would come up
 * unable to reach them. Read from the variables its containers really get, both ways:
 * the ones it calls, and the ones that call it.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { mergedEnv } from "@/lib/deploy-service";
import { resolveServiceReferences } from "@/lib/deploy/references";
import { parsePrivateNetwork, privateDomainOf, privateNameOf } from "@/lib/deploy/private-names";

/** A variable that holds nothing but a host. */
const HOST_KEY = /(HOST|SERVER|ADDR|ADDRESS|ENDPOINT|URL|URI|NODES?)$/i;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether any variable leads to one of these names. A bare name is an ordinary word
 *  ("web", "cache"), so it only counts where a host goes. */
export function mentions(
    env: Readonly<Record<string, string>>,
    names: { readonly full: readonly string[]; readonly bare: readonly string[] }
): boolean {
    const one = (list: readonly string[]) => list.filter(Boolean).map(escaped).join("|");
    const full = one(names.full);
    const bare = one(names.bare);
    const whole = full ? new RegExp(`(^|[^a-z0-9.-])(${full})($|[^a-z0-9-])`, "i") : null;
    const host = bare
        ? new RegExp(`(//|@)(${bare})($|[:/?,])|(^|[\\s,;=])(${bare}):\\d`, "i")
        : null;
    const alone = bare ? new RegExp(`^\\s*(${bare})\\s*$`, "i") : null;
    return Object.entries(env).some(
        ([key, value]) =>
            whole?.test(value) || host?.test(value) || (HOST_KEY.test(key) && alone?.test(value))
    );
}

const FACTS = {
    id: true,
    name: true,
    slug: true,
    environmentId: true,
    privateNetwork: true
} as const;

/** The names of the services and databases beside it that it cannot be parted from. */
export async function neighborsOf(app: {
    readonly id: string;
    readonly ownerId: string;
    readonly environmentId: string;
    readonly targetId: string;
}): Promise<string[]> {
    const beside = { environmentId: app.environmentId, targetId: app.targetId };
    const [apps, databases, links] = await Promise.all([
        prisma.application.findMany({ where: { ...beside, binnedAt: null }, select: FACTS }),
        prisma.managedDatabase.findMany({
            where: beside,
            select: { ...FACTS, containerName: true }
        }),
        prisma.privateLink.findMany({
            where: { OR: [{ sourceId: app.id }, { targetId: app.id }] },
            select: { sourceId: true, targetId: true }
        })
    ]);
    const self = apps.find((one) => one.id === app.id);
    if (!self) return [];
    const envOf = async (id: string) => {
        const own = await mergedEnv(app.environmentId, id);
        const scope = { environmentId: app.environmentId, applicationId: id, ownerId: app.ownerId };
        // One that would not deploy still says what it was written to reach.
        return resolveServiceReferences(own, scope).then(
            (answer) => answer.env,
            () => own
        );
    };
    const namesOf = (one: (typeof apps)[number] & { containerName?: string }) => ({
        full: [privateDomainOf(one), one.containerName ?? ""],
        bare: [privateNameOf(one), one.slug, ...parsePrivateNetwork(one.privateNetwork).aliases]
    });

    const found = new Map<string, string>();
    const env = await envOf(self.id);
    for (const one of [...apps, ...databases])
        if (one.id !== self.id && mentions(env, namesOf(one))) found.set(one.id, one.name);
    for (const one of apps) {
        if (one.id === self.id || found.has(one.id)) continue;
        if (mentions(await envOf(one.id), namesOf(self))) found.set(one.id, one.name);
    }

    const linked = links.map((link) => (link.sourceId === app.id ? link.targetId : link.sourceId));
    if (linked.length > 0) {
        const query = {
            where: { id: { in: linked }, targetId: app.targetId },
            select: { id: true, name: true }
        };
        const [others, stores] = await Promise.all([
            prisma.application.findMany(query),
            prisma.managedDatabase.findMany(query)
        ]);
        for (const one of [...others, ...stores]) found.set(one.id, one.name);
    }
    return [...found.values()].sort();
}
